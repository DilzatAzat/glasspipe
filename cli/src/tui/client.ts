import { request } from 'node:http';
import WebSocket from 'ws';
import { host, origin } from '../control.js';
import type { Snapshot, Source, Draft, Diff, Hit, Mark, Preview } from './model.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class Client {
  private lifetime = new AbortController();
  constructor(
    readonly port: number,
    readonly project: string,
  ) {}
  close() {
    this.lifetime.abort();
  }

  private json<T>(
    path: string,
    params: Record<string, string> = {},
    method = 'GET',
    body?: object,
  ): Promise<T> {
    const query = new URLSearchParams({ ...params, project_id: this.project });
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]);
    return new Promise((resolve, reject) => {
      const req = request(
        `${origin(this.port)}${path}?${query}`,
        {
          method,
          signal,
          headers: { Host: `${host}:${this.port}`, ...(body && { 'Content-Type': 'application/json' }) },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.once('error', reject);
          res.once('end', () => {
            try {
              const data = JSON.parse(raw);
              const status = res.statusCode ?? 0;
              if (status < 200 || status >= 300)
                throw new ApiError(status, data.code, data.error || `HTTP ${status}`);
              if (data.project_id !== this.project) throw new Error('项目不匹配');
              resolve(data);
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.once('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  async boards() {
    const data = await this.json<Snapshot>('/api/boards');
    if (!snapshot(data)) throw new Error('项目快照不完整');
    return data;
  }
  file(source: Source) {
    const { path, symbol, text } = source;
    const line = source.focus_line ?? source.line;
    return this.json<Preview>('/api/file', {
      path,
      ...(symbol && { symbol }),
      ...(text && { text }),
      ...(line && { around_line: String(line) }),
    });
  }
  diff(path: string, base?: string) {
    return this.json<Diff>('/api/diff', { path, ...(base && { base }) });
  }
  search(q: string) {
    return this.json<{ hits: Hit[] }>('/api/search', { q });
  }
  createRequest(draft: Draft) {
    return this.json<{ request: Mark }>('/api/requests', {}, 'POST', draft);
  }
  updateRequest(mark: Mark, state: 'done' | 'open') {
    return this.json<{ request: Mark }>(`/api/requests/${encodeURIComponent(mark.id)}`, {}, 'PATCH', {
      state,
      expected_revision: mark.revision,
    });
  }
  rescan() {
    return this.json<{ seq: number }>('/api/projects/rescan', {}, 'POST', {});
  }
}

type Frame = Partial<Snapshot> & { type?: string; activity?: Snapshot['live_activity'] };
const stream = (s: Frame) => JSON.stringify([s.instance_id, s.stream_id]);
const clock = (s: Frame) =>
  typeof s.instance_id === 'string' &&
  !!s.instance_id &&
  typeof s.stream_id === 'string' &&
  !!s.stream_id &&
  Number.isSafeInteger(s.seq) &&
  s.seq! >= 0;
function snapshot(s: Frame): s is Snapshot {
  return clock(s) && !!s.boards && !!s.node_freshness && Array.isArray(s.runs) && Array.isArray(s.requests);
}
const updates = new Set(['board_updated', 'activity_updated', 'requests_updated', 'runs_updated']);

// Only a full socket snapshot can move us to a different stream. A slow GET cannot
// undo a restart, a reconnect, or a more recent frame from the same subscription.
export class LiveFeed {
  private socket?: WebSocket;
  private retry?: NodeJS.Timeout;
  private attempts = 0;
  private retired = new Set<string>();
  private gap = 0;
  private epoch = 0;
  private stopped = false;
  private cleanup?: () => void;
  constructor(
    private client: Client,
    private current: Snapshot,
    private publish: (s: Snapshot) => void,
    private online: (ready: boolean) => void,
  ) {}

  accept(frame: Frame) {
    if (this.stopped || frame.project_id !== this.client.project || !clock(frame)) return;
    const prev = this.current;
    if (stream(frame) !== stream(prev)) {
      if (frame.type !== 'snapshot' || !snapshot(frame) || this.retired.has(stream(frame))) return;
      this.retired.add(stream(prev));
      this.epoch++;
      this.gap = 0;
    } else if (frame.seq! <= prev.seq) return;
    if (frame.type === 'snapshot') {
      if (!snapshot(frame)) return;
      this.current = frame;
    } else {
      if (!updates.has(frame.type ?? '')) return;
      if (frame.seq !== prev.seq + 1) {
        const first = !this.gap;
        this.gap = Math.max(this.gap, frame.seq!);
        if (first) void this.recover();
        return;
      }
      this.current = {
        ...prev,
        ...frame,
        live_activity:
          frame.activity === undefined
            ? frame.live_activity === undefined
              ? prev.live_activity
              : frame.live_activity
            : frame.activity,
      };
    }
    if (this.current.seq >= this.gap) this.gap = 0;
    this.publish(this.current);
  }

  private async recover() {
    const epoch = this.epoch;
    try {
      while (this.gap && epoch === this.epoch) {
        const goal = this.gap;
        const next = await this.client.boards();
        if (epoch !== this.epoch || !this.gap) return;
        if (stream(next) !== stream(this.current) || next.seq < goal) break;
        this.accept({ ...next, type: 'snapshot' });
      }
    } catch {
      /* Reconnect and request a new baseline. Never replay a mutation. */
    }
    if (epoch === this.epoch && this.gap) this.socket?.terminate();
  }

  start() {
    if (this.stopped || this.socket) return;
    const url = `ws://${host}:${this.client.port}/ws?project_id=${encodeURIComponent(this.client.project)}`;
    const ws = (this.socket = new WebSocket(url, {
      perMessageDeflate: false,
      headers: { Host: `${host}:${this.client.port}` },
    }));
    let ready = false,
      beat: NodeJS.Timeout | undefined,
      pong: NodeJS.Timeout | undefined;
    const first = setTimeout(() => ws.terminate(), 10000);
    this.cleanup = () => {
      this.epoch++;
      this.gap = 0;
      this.socket = undefined;
      clearTimeout(first);
      clearTimeout(pong);
      clearInterval(beat);
    };
    ws.on('message', (raw) => {
      if (ws !== this.socket) return;
      let frame: Frame;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (frame?.type === 'pong') {
        clearTimeout(pong);
        return;
      }
      if (frame?.project_id !== this.client.project) return;
      if (!ready) {
        if (frame.type !== 'snapshot' || !snapshot(frame) || this.retired.has(stream(frame))) return;
        clearTimeout(first);
        ready = true;
        this.attempts = 0;
        beat = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send('{"type":"ping"}');
          pong = setTimeout(() => ws.terminate(), 8000);
        }, 15000);
        this.online(true);
      }
      this.accept(frame);
    });
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      if (ws !== this.socket) return;
      this.cleanup?.();
      this.online(false);
      this.retry = setTimeout(() => this.start(), Math.min(500 * 2 ** this.attempts++, 15000));
    });
  }
  close() {
    this.stopped = true;
    this.epoch++;
    clearTimeout(this.retry);
    const ws = this.socket;
    this.cleanup?.();
    ws?.terminate();
  }
}
