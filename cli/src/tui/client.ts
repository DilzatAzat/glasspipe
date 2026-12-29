import { request } from 'node:http';
import WebSocket from 'ws';
import { CliError, host, origin } from '../control.js';
import type {
  Snapshot,
  Source,
  Draft,
  Diff,
  Hit,
  Mark,
  Preview,
  FileTree,
  GitBranches,
  GitDiff,
  GitLog,
  GitStatus,
} from './model.js';

const maxResponseBytes = 32 * 1024 * 1024;
const indexWrite = 35_000;
const longWrite = 125_000;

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
    timeout = 15000,
  ): Promise<T> {
    const query = new URLSearchParams({ ...params, project_id: this.project });
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(timeout)]);
    return new Promise((resolve, reject) => {
      const req = request(
        `${origin(this.port)}${path}?${query}`,
        {
          method,
          signal,
          headers: { Host: `${host}:${this.port}`, ...(body && { 'Content-Type': 'application/json' }) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponseBytes) {
              reject(new CliError(7, '项目服务响应超过 32 MB，已停止读取。'));
              res.destroy();
              return;
            }
            chunks.push(chunk);
          });
          res.once('error', reject);
          res.once('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
    if (!snapshot(data)) throw new CliError(7, '项目快照不完整');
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

  // ---- Git workbench and file tree (V1.5). Every write returns the fresh status. ----
  gitStatus() {
    return this.json<GitStatus>('/api/git/status');
  }
  gitDiff(target: { path?: string; staged?: boolean; commit?: string }) {
    return this.json<GitDiff>('/api/git/diff', {
      ...(target.path && { path: target.path }),
      ...(target.staged !== undefined && { staged: target.staged ? '1' : '0' }),
      ...(target.commit && { commit: target.commit }),
    });
  }
  gitBranches() {
    return this.json<GitBranches>('/api/git/branches');
  }
  gitLog(limit = 25) {
    return this.json<GitLog>('/api/git/log', { limit: String(limit) });
  }
  tree() {
    return this.json<FileTree>('/api/tree');
  }
  // Write timeouts outlast the service's own (30 s for index writes, 120 s for commit, checkout
  // and push), so the service always answers first: success, failure or "result unknown".
  gitStage(target: { paths?: string[]; all?: boolean }) {
    return this.json<{ status: GitStatus }>('/api/git/stage', {}, 'POST', target, indexWrite);
  }
  gitUnstage(target: { paths?: string[]; all?: boolean }) {
    return this.json<{ status: GitStatus }>('/api/git/unstage', {}, 'POST', target, indexWrite);
  }
  gitDiscard(path: string, untracked: boolean) {
    return this.json<{ status: GitStatus }>(
      '/api/git/discard',
      {},
      'POST',
      { path, ...(untracked && { untracked: true }) },
      indexWrite,
    );
  }
  gitCommit(message: string) {
    return this.json<{ hash: string; subject: string; status: GitStatus }>(
      '/api/git/commit',
      {},
      'POST',
      { message },
      longWrite,
    );
  }
  gitCheckout(branch: string) {
    return this.json<{ status: GitStatus }>('/api/git/checkout', {}, 'POST', { branch }, longWrite);
  }
  /** The service pushes only if the branch and HEAD still match what the user confirmed (else 409). */
  gitPush(expected: { expected_branch: string; expected_head: string | null }) {
    return this.json<{ output: string; status: GitStatus }>('/api/git/push', {}, 'POST', expected, longWrite);
  }
}

type Frame = Partial<Snapshot> & { type?: string; activity?: Snapshot['live_activity'] };
const stream = (s: Frame) => JSON.stringify([s.instance_id, s.stream_id]);
const clock = (s: Frame): s is Frame & { seq: number } =>
  typeof s.instance_id === 'string' &&
  !!s.instance_id &&
  typeof s.stream_id === 'string' &&
  !!s.stream_id &&
  Number.isSafeInteger(s.seq) &&
  s.seq! >= 0;
function snapshot(s: Frame): s is Snapshot {
  return (
    clock(s) &&
    !!s.boards &&
    typeof s.boards === 'object' &&
    !Array.isArray(s.boards) &&
    Object.values(s.boards).every((b) => Array.isArray(b?.nodes) && Array.isArray(b?.edges)) &&
    !!s.node_freshness &&
    Array.isArray(s.runs) &&
    Array.isArray(s.requests)
  );
}
type Gap = { stream: string; seq: number };
const updates = new Set(['board_updated', 'activity_updated', 'requests_updated', 'runs_updated']);

// Only a full socket snapshot can move us to a different stream. A slow GET cannot
// undo a restart, a reconnect, or a more recent frame from the same subscription.
export class LiveFeed {
  private socket?: WebSocket;
  private retry?: NodeJS.Timeout;
  private attempts = 0;
  private retired = new Set<string>();
  private gap?: Gap;
  private onBaseline?: () => void;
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
    const key = stream(frame);
    const changed = key !== stream(prev);
    if (this.retired.has(key)) return;
    if (!changed && frame.seq <= prev.seq && !this.onBaseline) return;
    if (frame.type === 'snapshot') {
      if (!snapshot(frame)) return this.rehydrate(key, frame.seq);
      this.onBaseline?.();
      if (changed) {
        this.retired.add(stream(prev));
        if (this.gap?.stream !== key) this.gap = undefined;
      } else if (frame.seq <= prev.seq) return;
      this.current = frame;
    } else {
      if (!updates.has(frame.type ?? '')) return;
      if (changed || this.onBaseline) {
        // While repairing the first snapshot, remember any newer watermark.
        if (this.gap?.stream === key) this.rehydrate(key, frame.seq);
        return;
      }
      if (frame.seq !== prev.seq + 1 || (frame.type === 'board_updated' && !frame.boards))
        return this.rehydrate(key, frame.seq);
      const next = {
        ...prev,
        ...frame,
        live_activity:
          frame.activity === undefined
            ? frame.live_activity === undefined
              ? prev.live_activity
              : frame.live_activity
            : frame.activity,
      };
      if (!snapshot(next)) return this.rehydrate(key, frame.seq);
      this.current = next;
    }
    if (this.gap?.stream === key && this.current.seq >= this.gap.seq) this.gap = undefined;
    this.publish(this.current);
  }

  // Missing and malformed frames both require a full snapshot, never a partial
  // merge. The gap object also identifies the subscription owning the pending GET.
  private rehydrate(key: string, seq: number) {
    if (this.gap?.stream === key) {
      this.gap.seq = Math.max(this.gap.seq, seq);
      return;
    }
    this.gap = { stream: key, seq };
    void this.recover(this.gap);
  }

  private async recover(gap: Gap) {
    try {
      while (this.gap === gap) {
        const goal = gap.seq;
        const next = await this.client.boards();
        if (this.gap !== gap) return;
        if (stream(next) !== gap.stream || next.seq < goal || !snapshot(next)) break;
        if (next.seq < gap.seq) continue;
        this.gap = undefined;
        this.accept({ ...next, type: 'snapshot' });
        return;
      }
    } catch {
      /* Reconnect and request a new baseline. Never replay a mutation. */
    }
    if (this.gap === gap) this.socket?.terminate();
  }

  start() {
    if (this.stopped || this.socket) return;
    const url = `ws://${host}:${this.client.port}/ws?project_id=${encodeURIComponent(this.client.project)}`;
    const ws = (this.socket = new WebSocket(url, {
      perMessageDeflate: false,
      headers: { Host: `${host}:${this.client.port}` },
    }));
    let beat: NodeJS.Timeout | undefined, pong: NodeJS.Timeout | undefined;
    const first = setTimeout(() => ws.terminate(), 10000);
    this.cleanup = () => {
      this.gap = undefined;
      this.onBaseline = undefined;
      this.socket = undefined;
      clearTimeout(first);
      clearTimeout(pong);
      clearInterval(beat);
    };
    this.onBaseline = () => {
      this.onBaseline = undefined;
      clearTimeout(first);
      this.attempts = 0;
      beat = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send('{"type":"ping"}');
        pong = setTimeout(() => ws.terminate(), 8000);
      }, 15000);
      this.online(true);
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
    this.gap = undefined;
    clearTimeout(this.retry);
    const ws = this.socket;
    this.cleanup?.();
    ws?.terminate();
  }
}
