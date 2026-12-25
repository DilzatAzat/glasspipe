import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { BoardStore, MutationResult } from './store.js';
import type { NoteEvent } from './notes.js';
import type { MutatingTool } from './tools.js';
import type { LiveActivity } from './types.js';

/** Source of the runtime activity overlay; omitted when the watcher is off. */
export interface ActivitySource {
  current(): LiveActivity | null;
  /** Re-match the cached scan against the given boards and return the result. */
  rematch(boards: MutationResult<unknown>['boards']): LiveActivity | null;
}

const HEARTBEAT_MS = 30_000;

type TrackedSocket = WebSocket & { isAlive?: boolean };

/** WebSocket fan-out for board snapshots and updates (docs/CONTRACT.md §5). */
export class WsHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private readonly heartbeat: NodeJS.Timeout;

  constructor(
    private readonly store: BoardStore,
    private readonly activity: ActivitySource | null = null,
  ) {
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

  broadcast(event: MutatingTool | NoteEvent, result: MutationResult<unknown>): void {
    this.sendAll({
      type: 'board_updated',
      project_name: result.project_name,
      board_id: result.board_id,
      board: result.board,
      boards: result.boards,
      event,
      live_activity: this.activity?.rematch(result.boards) ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  broadcastActivity(activity: LiveActivity): void {
    this.sendAll({
      type: 'activity_updated',
      project_name: this.store.projectName,
      activity,
      timestamp: new Date().toISOString(),
    });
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
    send(ws, {
      type: 'snapshot',
      project_name: this.store.projectName,
      boards: this.store.snapshot().boards,
      live_activity: this.activity?.current() ?? null,
      timestamp: new Date().toISOString(),
    });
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
