import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { McpHttpHandler } from './mcpHttp.js';
import { BoardStore, resolveTarget } from './store.js';
import { createMcpServer } from './tools.js';
import type { LiveActivity } from './types.js';
import { ActivityWatcher } from './watcher.js';
import { WsHub } from './wsHub.js';

const PORT = parsePort(process.env.PORT, 3100);
// Loopback by default: the board has no auth. Set HOST=0.0.0.0 to expose it on the network.
const HOST = process.env.HOST || '127.0.0.1';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, mcp-session-id, Accept, mcp-protocol-version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version',
  'Access-Control-Max-Age': '86400',
};

async function main(): Promise<void> {
  const store = new BoardStore(resolveTarget());
  await store.init();

  // The callback closes over `hub`, which is declared next; it only fires after
  // watcher.start(), which runs once the server is listening.
  const watcher = createWatcher(store, (activity) => hub.broadcastActivity(activity));
  const hub = new WsHub(store, watcher);
  const mcp = new McpHttpHandler({
    createServer: () => createMcpServer(store, (event, result) => hub.broadcast(event, result)),
    // DNS-rebinding protection only makes sense while bound to loopback.
    allowedHosts: LOOPBACK.has(HOST) ? ['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${PORT}`) : [],
  });

  const server = createServer((req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    route(req, res).catch((err) => {
      console.error('[http] unhandled error', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (pathname === '/mcp') return mcp.handle(req, res);
    if (pathname === '/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        project_name: store.projectName,
        project_dir: store.projectDir,
        boards: store.boardIds(),
      });
    }
    if (pathname === '/api/boards' && req.method === 'GET') {
      const { version, boards } = store.snapshot();
      return sendJson(res, 200, {
        version,
        project_name: store.projectName,
        project_dir: store.projectDir,
        boards,
        live_activity: watcher?.current() ?? null,
      });
    }
    if (pathname === '/api/activity' && req.method === 'GET') {
      return sendJson(res, 200, { activity: watcher?.current() ?? null });
    }
    sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
  }

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/ws') {
      hub.handleUpgrade(req, socket, head);
    } else {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    }
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[server] port ${PORT} is already in use. Stop the other process or set PORT.`);
    } else {
      console.error('[server] failed:', err);
    }
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    const shown = LOOPBACK.has(HOST) ? 'localhost' : HOST;
    console.log(`[server] project   : ${store.projectName}${store.projectDir ? ` (${store.projectDir})` : ''}`);
    console.log(`[server] data file : ${store.filePath}`);
    console.log(`[server] REST      : http://${shown}:${PORT}/api/boards`);
    console.log(`[server] MCP       : http://${shown}:${PORT}/mcp`);
    console.log(`[server] WebSocket : ws://${shown}:${PORT}/ws`);
    console.log(
      watcher
        ? `[server] watcher   : polling ${store.projectDir} every ${watcher.intervalMs} ms`
        : `[server] watcher   : off${process.env.PIPELINE_WATCH === '0' ? ' (PIPELINE_WATCH=0)' : ' (no project_dir)'}`,
    );
    if (watcher) {
      // Start only after binding so a port clash exits before any git/ps child is spawned.
      watcher.start();
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    server.close();
    server.closeAllConnections();
    await Promise.allSettled([watcher?.stop(), hub.close(), mcp.closeAll(), store.flush()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

/** Watcher runs when there is a project directory and PIPELINE_WATCH is not "0". */
function createWatcher(store: BoardStore, onChange: (activity: LiveActivity) => void): ActivityWatcher | null {
  if (!store.projectDir || process.env.PIPELINE_WATCH === '0') return null;
  return new ActivityWatcher({
    projectDir: store.projectDir,
    projectName: () => store.projectName,
    intervalMs: parseInterval(process.env.PIPELINE_WATCH_INTERVAL_MS, 3000),
    getBoards: () => store.boardsView(),
    onChange,
  });
}

function parseInterval(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 250) throw new Error(`Invalid PIPELINE_WATCH_INTERVAL_MS: ${raw} (min 250)`);
  return Math.floor(n);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid PORT: ${raw}`);
  return n;
}

main().catch((err) => {
  console.error('[server] startup failed:', err);
  process.exit(1);
});
