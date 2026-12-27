import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { BoardUpdate, Lease, ProjectContext, ProjectManager } from './projects.js';
import type { HarnessRun, LiveActivity, SnapshotPayload } from './types.js';

const HEARTBEAT_MS = 30_000;
/** A client that cannot keep up with this much unsent data is closed with 1013. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

/** Comparable form of the session runs in a run list ("[]" when there are none). */
function sessionSig(runs: HarnessRun[]): string {
  return JSON.stringify(runs.filter((r) => r.source === 'session'));
}

type TrackedSocket = WebSocket & { isAlive?: boolean; projectId?: string };

/**
 * WebSocket fan-out (docs/CONTRACT.md §5.2, §7.2.3).
 *
 * Daemon: each socket is pinned at upgrade to one project and holds a watcher lease on it.
 * Subscribers live in Map<projectId, Set<socket>>; every broadcast of a project bumps that
 * project's `seq` and goes only to its subscribers. The initial snapshot is sent inside the
 * project's derive queue together with joining the set, and does not bump `seq`.
 *
 * Legacy: sockets are not pinned; they follow the single active project as before.
 */
export class WsHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private readonly heartbeat: NodeJS.Timeout;
  /** Last session-run payload sent per `${project_id}:${stream_id}`, so unchanged polls do not re-send runs. */
  private readonly lastSessionRuns = new Map<string, string>();
  private readonly subscribers = new Map<string, Set<TrackedSocket>>();
  private readonly legacySockets = new Set<TrackedSocket>();
  private closing = false;

  constructor(private readonly manager: ProjectManager) {
    this.wss.on('connection', (ws: TrackedSocket) => this.onConnection(ws));
    // Drop peers that stop answering protocol-level pings (sleeping laptops, dead tabs).
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients as Set<TrackedSocket>) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        ws.ping();
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }

  /** Subscriber counts per project (status / tests). */
  counts(): Record<string, number> {
    return Object.fromEntries([...this.subscribers].map(([id, set]) => [id, set.size]));
  }

  private get legacy(): boolean {
    return this.manager.mode === 'legacy';
  }

  /** Legacy upgrade: the socket follows the active project. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws: TrackedSocket) => {
      this.wss.emit('connection', ws, req);
      this.legacySockets.add(ws);
      ws.on('close', () => this.legacySockets.delete(ws));
      send(ws, { type: 'snapshot', ...this.manager.snapshot(), timestamp: new Date().toISOString() });
    });
  }

  /**
   * Daemon upgrade for a project already validated and acquired by the caller. The lease is
   * released exactly once when the socket closes (or the upgrade fails).
   */
  handleProjectUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, lease: Lease): void {
    const ctx = lease.ctx;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      lease.release();
    };
    socket.once('close', release);
    // The client may have gone while the project was loading: nothing to hand over.
    if (socket.destroyed || !socket.writable || this.closing) {
      release();
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws: TrackedSocket) => {
      this.wss.emit('connection', ws, req);
      ws.projectId = ctx.id;
      ws.on('close', () => {
        this.subscribers.get(ctx.id)?.delete(ws);
        if (this.subscribers.get(ctx.id)?.size === 0) this.subscribers.delete(ctx.id);
        release();
      });
      // Join + initial unicast in one synchronous step: every publish is synchronous too, so
      // none can fall between them. The snapshot is the one published with the current seq,
      // so this never waits for a running freshness pass (first index of a large repo).
      if (ws.readyState !== WebSocket.OPEN || this.closing) return;
      let set = this.subscribers.get(ctx.id);
      if (!set) this.subscribers.set(ctx.id, (set = new Set()));
      set.add(ws);
      this.sendTo(ws, JSON.stringify(this.frame(ctx, 'snapshot', this.manager.publishedSnapshot(ctx))));
    });
  }

  /** Common fields of every message of a project, at its current seq. */
  private frame(ctx: ProjectContext, type: string, body: object): object {
    return {
      type,
      ...body,
      project_id: ctx.id,
      instance_id: this.manager.instanceId,
      stream_id: ctx.streamId,
      seq: ctx.seq,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Publishes one message of `ctx`: advances the project's seq and, in daemon mode, commits
   * the snapshot that goes with it in the same synchronous step (REST and new subscribers
   * read that snapshot). `body` is built after the snapshot so both describe one state.
   */
  private publish(ctx: ProjectContext, type: string, body: (snap: SnapshotPayload) => object): void {
    if (this.legacy) {
      // A write that lands after the user switched projects must not reach the new project's view.
      if (ctx !== this.manager.active()) return;
      ctx.seq += 1;
      const payload = JSON.stringify(this.frame(ctx, type, body(this.manager.snapshot(ctx))));
      for (const ws of this.legacySockets) this.sendTo(ws, payload);
      return;
    }
    if (!this.manager.isCurrent(ctx) || this.manager.isStopped) return;
    ctx.seq += 1;
    const snap = this.manager.publishedSnapshot(ctx, true);
    const payload = JSON.stringify(this.frame(ctx, type, body(snap)));
    for (const ws of this.subscribers.get(ctx.id) ?? []) this.sendTo(ws, payload);
  }

  /** Legacy messages keep the project list; daemon deltas never carry other projects. */
  private projectList(): object {
    return this.legacy ? { projects: this.manager.projects() } : {};
  }

  private sessionKey(ctx: ProjectContext): string {
    return `${ctx.id}:${ctx.streamId}`;
  }

  /** Full state of a project (switch, rescan, indexing done, MCP presence). */
  broadcastSnapshot(ctx: ProjectContext): void {
    if (this.legacy && ctx !== this.manager.active()) return;
    this.publish(ctx, 'snapshot', (snap) => {
      // The snapshot already carries the session runs: make them the baseline for later diffs.
      this.lastSessionRuns.set(this.sessionKey(ctx), sessionSig(snap.runs));
      return snap;
    });
  }

  /**
   * Session runs are derived from the watcher's live events and node matches, which change
   * on activity polls and on rematch after a board write. Pushes runs_updated only when the
   * derived session runs differ from what was last sent (no events = "[]").
   */
  private syncSessionRuns(ctx: ProjectContext): void {
    const key = this.sessionKey(ctx);
    const sig = sessionSig(this.manager.runsOf(ctx));
    if (sig === (this.lastSessionRuns.get(key) ?? '[]')) return;
    this.lastSessionRuns.set(key, sig);
    this.broadcastRuns(ctx);
  }

  /**
   * Called by ProjectManager.commit inside the project's derive queue, so `update` and
   * ctx.freshness describe the same, latest store revision.
   */
  broadcast(event: string, ctx: ProjectContext, update: BoardUpdate): void {
    if (this.legacy && ctx !== this.manager.active()) return;
    // rematch() before the snapshot is committed, so both carry the same node matches.
    const live = ctx.watcher?.rematch(update.boards) ?? null;
    this.publish(ctx, 'board_updated', () => ({
      project_name: ctx.name,
      board_id: update.board_id,
      board: update.board ?? null,
      boards: update.boards,
      event,
      head_commit: ctx.freshness.head_commit,
      node_freshness: ctx.freshness.node_freshness,
      live_activity: live,
      ...this.projectList(),
      requests: ctx.requests.list(),
    }));
    // rematch() just relinked live events to the new boards: session run steps may now
    // point at different nodes, and the next poll will not notice (same signature).
    this.syncSessionRuns(ctx);
  }

  /** Reported runs changed (docs/CONTRACT.md §6.1). Includes synthesized session runs. */
  broadcastRuns(ctx: ProjectContext): void {
    this.publish(ctx, 'runs_updated', (snap) => ({ runs: this.legacy ? this.manager.runsOf(ctx) : snap.runs }));
  }

  /** Request queue changed (docs/CONTRACT.md §1.4). */
  broadcastRequests(ctx: ProjectContext): void {
    this.publish(ctx, 'requests_updated', () => ({ requests: ctx.requests.list(), ...this.projectList() }));
  }

  broadcastActivity(ctx: ProjectContext, activity: LiveActivity): void {
    if (this.legacy && ctx !== this.manager.active()) return;
    this.publish(ctx, 'activity_updated', () => ({
      project_name: ctx.name,
      activity,
      head_commit: ctx.freshness.head_commit,
      node_freshness: ctx.freshness.node_freshness,
      ...this.projectList(),
    }));
    this.syncSessionRuns(ctx);
  }

  /** Drops per-stream caches of an evicted context. */
  forget(ctx: ProjectContext): void {
    this.lastSessionRuns.delete(this.sessionKey(ctx));
  }

  /** Closes every socket (1001 on legacy shutdown, 1012 "service restart" on daemon drain). */
  close(code = this.legacy ? 1001 : 1012, reason = this.legacy ? 'Server shutting down' : 'Service restart'): Promise<void> {
    this.closing = true;
    clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.close(code, reason);
    return new Promise((resolve) => {
      const force = setTimeout(() => {
        for (const ws of this.wss.clients) ws.terminate();
      }, 2000);
      force.unref();
      this.wss.close(() => {
        clearTimeout(force);
        resolve();
      });
    });
  }

  private onConnection(ws: TrackedSocket): void {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('error', (err) => console.warn('[ws] client error:', err.message));
    ws.on('message', (data) => {
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      // Application ping/pong does not take a sequence number.
      if (typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'ping') {
        send(ws, { type: 'pong', timestamp: new Date().toISOString() });
      }
    });
  }

  private sendTo(ws: TrackedSocket, payload: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount + payload.length > MAX_BUFFERED_BYTES) {
      // Too far behind: drop it; the client reconnects and gets a full snapshot.
      ws.close(1013, 'Client too slow; reconnect');
      return;
    }
    ws.send(payload);
  }
}

function send(ws: WebSocket, message: object): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}
