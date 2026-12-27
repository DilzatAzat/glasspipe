import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { BoardUpdate, ProjectContext, ProjectManager } from './projects.js';
import type { HarnessRun, LiveActivity } from './types.js';

const HEARTBEAT_MS = 30_000;

/** Comparable form of the session runs in a run list ("[]" when there are none). */
function sessionSig(runs: HarnessRun[]): string {
  return JSON.stringify(runs.filter((r) => r.source === 'session'));
}

type TrackedSocket = WebSocket & { isAlive?: boolean };

/** WebSocket fan-out for snapshots and updates of the active project (docs/CONTRACT.md §5.2). */
export class WsHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private readonly heartbeat: NodeJS.Timeout;
  /** Last session-run payload sent per project, so unchanged polls do not re-send runs. */
  private readonly lastSessionRuns = new Map<string, string>();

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

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
  }

  /** Full state of the active project (project switch, rescan). */
  broadcastSnapshot(): void {
    const snap = this.manager.snapshot();
    // The snapshot already carries the session runs: make them the baseline for later diffs.
    this.lastSessionRuns.set(snap.project_id, sessionSig(snap.runs));
    this.sendAll({ type: 'snapshot', ...snap, timestamp: new Date().toISOString() });
  }

  /**
   * Session runs are derived from the watcher's live events and node matches, which change
   * on activity polls and on rematch after a board write. Pushes runs_updated only when the
   * derived session runs differ from what was last sent (no events = "[]").
   */
  private syncSessionRuns(ctx: ProjectContext): void {
    const sig = sessionSig(this.manager.runsOf(ctx));
    if (sig === (this.lastSessionRuns.get(ctx.id) ?? '[]')) return;
    this.lastSessionRuns.set(ctx.id, sig);
    this.broadcastRuns(ctx);
  }

  /**
   * Called by ProjectManager.commit inside the project's derive queue, so `update` and
   * ctx.freshness describe the same, latest store revision.
   */
  broadcast(event: string, ctx: ProjectContext, update: BoardUpdate): void {
    // A write that lands after the user switched projects must not reach the new project's view.
    if (ctx !== this.manager.active()) return;
    this.sendAll({
      type: 'board_updated',
      project_id: ctx.id,
      project_name: ctx.name,
      board_id: update.board_id,
      board: update.board ?? null,
      boards: update.boards,
      event,
      head_commit: ctx.freshness.head_commit,
      node_freshness: ctx.freshness.node_freshness,
      live_activity: ctx.watcher?.rematch(update.boards) ?? null,
      projects: this.manager.projects(),
      requests: ctx.requests.list(),
      timestamp: new Date().toISOString(),
    });
    // rematch() just relinked live events to the new boards: session run steps may now
    // point at different nodes, and the next poll will not notice (same signature).
    this.syncSessionRuns(ctx);
  }

  /** Reported runs changed (docs/CONTRACT.md §6.1). Includes synthesized session runs. */
  broadcastRuns(ctx: ProjectContext): void {
    if (ctx !== this.manager.active()) return;
    this.sendAll({
      type: 'runs_updated',
      project_id: ctx.id,
      runs: this.manager.runsOf(ctx),
      timestamp: new Date().toISOString(),
    });
  }

  /** Request queue changed (docs/CONTRACT.md §1.4). */
  broadcastRequests(ctx: ProjectContext): void {
    if (ctx !== this.manager.active()) return;
    this.sendAll({
      type: 'requests_updated',
      project_id: ctx.id,
      requests: ctx.requests.list(),
      projects: this.manager.projects(),
      timestamp: new Date().toISOString(),
    });
  }

  broadcastActivity(ctx: ProjectContext, activity: LiveActivity): void {
    if (ctx !== this.manager.active()) return;
    this.sendAll({
      type: 'activity_updated',
      project_id: ctx.id,
      project_name: ctx.name,
      activity,
      head_commit: ctx.freshness.head_commit,
      node_freshness: ctx.freshness.node_freshness,
      projects: this.manager.projects(),
      timestamp: new Date().toISOString(),
    });
    this.syncSessionRuns(ctx);
  }

  close(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.close(1001, 'Server shutting down');
    return new Promise((resolve) => this.wss.close(() => resolve()));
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
      if (typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'ping') {
        send(ws, { type: 'pong', timestamp: new Date().toISOString() });
      }
    });
    send(ws, { type: 'snapshot', ...this.manager.snapshot(), timestamp: new Date().toISOString() });
  }

  private sendAll(message: object): void {
    const payload = JSON.stringify(message);
    for (const ws of this.wss.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(payload);
    }
  }
}

function send(ws: WebSocket, message: object): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}
