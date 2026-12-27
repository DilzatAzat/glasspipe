import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { FileAccessError, type ReadOptions } from './files.js';
import { McpHttpHandler, readJsonBody } from './mcpHttp.js';
import { NoteError, NotesService, validateNotePatch, validateNoteText } from './notes.js';
import { readGitState } from './freshness.js';
import { optionsFromEnv, ProjectError, ProjectManager, type ProjectContext } from './projects.js';
import { DEFAULT_LIMIT, search } from './search.js';
import { fileDiff } from './diff.js';
import { RequestError, validateNewRequest, validateRequestPatch } from './requests.js';
import { RunError, validateFinish, validateNewRun, validateSpan } from './runs.js';
import { ReadOnlyError, StoreError } from './store.js';
import { createMcpServer } from './tools.js';
import { WsHub } from './wsHub.js';

const PORT = parsePort(process.env.PORT, 3100);
// Loopback by default: the board has no auth. Set HOST=0.0.0.0 to expose it on the network.
const HOST = process.env.HOST || '127.0.0.1';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, mcp-session-id, Accept, mcp-protocol-version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version',
  'Access-Control-Max-Age': '86400',
};

/** Error carrying an HTTP status; every route maps known errors through this. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function main(): Promise<void> {
  // The callbacks close over `hub`, which is created right after; they only fire once the
  // manager is initialized and the server is listening.
  const manager = new ProjectManager(optionsFromEnv(), {
    onSnapshot: () => hub.broadcastSnapshot(),
    onActivity: (ctx, activity) => hub.broadcastActivity(ctx, activity),
    onBoardUpdated: (event, ctx, update) => hub.broadcast(event, ctx, update),
    onRequestsUpdated: (ctx) => hub.broadcastRequests(ctx),
    onRunsUpdated: (ctx) => hub.broadcastRuns(ctx),
  });
  const hub = new WsHub(manager);
  await manager.init();
  await manager.loadSummaries();

  const notes = new NotesService(manager);
  let port = PORT;
  const mcp = new McpHttpHandler({
    createServer: () => createMcpServer(manager),
    // A new client changes mcp_connected / mcp_clients: push a snapshot so open tabs update.
    onClientInitialized: (name) => {
      if (manager.noteMcpClient(name)) hub.broadcastSnapshot();
    },
    // DNS-rebinding protection only makes sense while bound to loopback. PORT=0 resolves after listen.
    allowedHosts: LOOPBACK.has(HOST) ? ['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${port}`) : [],
    allowedHostsFn: LOOPBACK.has(HOST) ? () => ['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${port}`) : undefined,
  });

  const server = createServer((req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    route(req, res).catch((err) => {
      const status = errorStatus(err);
      if (status) return sendJson(res, status, { error: (err as Error).message });
      console.error('[http] unhandled error', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const { pathname, searchParams } = url;

    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (pathname === '/mcp') return mcp.handle(req, res);

    // Pinned once per request: every read, write and response below uses this context, even
    // after awaits during which another client may switch the active project.
    const ctx = manager.active();
    if (pathname === '/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        project_id: ctx.id,
        project_name: ctx.name,
        project_dir: ctx.dir,
        is_demo: ctx.isDemo,
        boards: ctx.store.boardIds(),
      });
    }
    if (pathname === '/api/boards' && req.method === 'GET') return sendJson(res, 200, manager.snapshot());
    if (pathname === '/api/activity' && req.method === 'GET') {
      return sendJson(res, 200, { activity: ctx.watcher?.current() ?? null });
    }
    if (pathname === '/api/projects' && req.method === 'GET') {
      return sendJson(res, 200, { active_project_id: ctx.id, projects: manager.projects() });
    }
    if (pathname === '/api/projects/active' && req.method === 'POST') {
      const body = await readBody(req);
      const project_id = typeof body.project_id === 'string' && body.project_id ? body.project_id : undefined;
      const project_dir = typeof body.project_dir === 'string' && body.project_dir ? body.project_dir : undefined;
      if (!project_id && !project_dir) throw new HttpError(400, 'Pass project_id or project_dir');
      return sendJson(res, 200, await manager.activate({ project_id, project_dir }));
    }
    if (pathname === '/api/projects/rescan' && req.method === 'POST') {
      return sendJson(res, 200, await manager.rescan());
    }
    if (pathname === '/api/search' && req.method === 'GET') {
      manager.assertProject(ctx, searchParams.get('project_id'));
      const q = searchParams.get('q') ?? '';
      const limit = Number(searchParams.get('limit') ?? DEFAULT_LIMIT);
      return sendJson(res, 200, { query: q, hits: search(q, ctx.store.boardsView(), ctx.coldStart, limit, ctx.freshness.node_freshness) });
    }
    if (pathname === '/api/file' && req.method === 'GET') {
      manager.assertProject(ctx, searchParams.get('project_id'));
      if (ctx.isDemo) throw new HttpError(404, 'Demo project has no local repository');
      if (!ctx.files) throw new HttpError(404, 'No project directory configured');
      return sendJson(res, 200, await ctx.files.read(searchParams.get('path') ?? '', readOptions(searchParams)));
    }
    if (pathname === '/api/diff' && req.method === 'GET') {
      manager.assertProject(ctx, searchParams.get('project_id'));
      if (ctx.isDemo || !ctx.dir) throw new HttpError(404, 'Demo project has no local repository');
      return sendJson(res, 200, await fileDiff(ctx.dir, searchParams.get('path') ?? '', searchParams.get('base')));
    }
    // Harness runs (docs/CONTRACT.md §6.2).
    if (pathname === '/api/runs' || pathname === '/api/runs/start') {
      manager.assertProject(ctx, searchParams.get('project_id'));
      if (pathname === '/api/runs' && req.method === 'GET') return sendJson(res, 200, { project_id: ctx.id, runs: manager.runsOf(ctx) });
      if (req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateNewRun(await readBody(req), 'api');
        const run = await writable.runs.start(input);
        manager.runsChanged(writable);
        return sendJson(res, 201, { run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      res.setHeader('Allow', pathname === '/api/runs' ? 'GET, POST, OPTIONS' : 'POST, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`);
    }
    const runRoute = /^\/api\/runs\/([^/]+)(?:\/(spans|finish))?\/?$/.exec(pathname);
    if (runRoute) {
      manager.assertProject(ctx, searchParams.get('project_id'));
      const runId = decode(runRoute[1]);
      const action = runRoute[2];
      // Order: unsupported method (405) -> read-only demo (403) -> read-only session run (400).
      const allowed = action ? req.method === 'POST' : req.method === 'GET' || req.method === 'DELETE';
      if (!allowed) {
        res.setHeader('Allow', action ? 'POST, OPTIONS' : 'GET, DELETE, OPTIONS');
        throw new HttpError(405, `Method ${req.method} not allowed`);
      }
      if (req.method !== 'GET') manager.writableContext(ctx);
      if (req.method !== 'GET' && runId.startsWith('session-')) {
        throw new HttpError(400, 'Runs from local AI sessions are captured automatically and cannot be changed or deleted');
      }
      if (!action && req.method === 'GET') {
        const run = manager.runsOf(ctx).find((r) => r.id === runId);
        if (!run) throw new HttpError(404, `Run "${runId}" not found`);
        return sendJson(res, 200, { run });
      }
      if (!action && req.method === 'DELETE') {
        const writable = manager.writableContext(ctx);
        await writable.runs.remove(runId);
        manager.runsChanged(writable);
        return sendJson(res, 200, { deleted: true, runs: manager.runsOf(writable) });
      }
      if (action === 'spans' && req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateSpan(await readBody(req), manager.projectRoots(writable));
        const { span, run } = await writable.runs.recordSpan(runId, input, writable.store.boardsView());
        manager.runsChanged(writable);
        return sendJson(res, 201, { span, run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      if (action === 'finish' && req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateFinish(await readBody(req));
        const run = await writable.runs.finish(runId, input);
        manager.runsChanged(writable);
        return sendJson(res, 200, { run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      res.setHeader('Allow', action ? 'POST, OPTIONS' : 'GET, DELETE, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`);
    }
    if (pathname === '/api/requests') {
      manager.assertProject(ctx, searchParams.get('project_id'));
      if (req.method === 'GET') return sendJson(res, 200, { project_id: ctx.id, requests: ctx.requests.list() });
      if (req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateNewRequest(await readBody(req));
        const head = writable.dir ? (await readGitState(writable.dir, []).catch(() => null))?.head ?? null : null;
        const request = await writable.requests.create(input, writable.store.boardsView(), head);
        manager.requestsChanged(writable);
        return sendJson(res, 201, { request, requests: writable.requests.list() });
      }
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`);
    }
    const requestRoute = /^\/api\/requests\/([^/]+)\/?$/.exec(pathname);
    if (requestRoute) {
      manager.assertProject(ctx, searchParams.get('project_id'));
      const id = decode(requestRoute[1]);
      if (req.method === 'PATCH') {
        const writable = manager.writableContext(ctx);
        const patch = validateRequestPatch(await readBody(req));
        const request = await writable.requests.update(id, patch);
        manager.requestsChanged(writable);
        return sendJson(res, 200, { request, requests: writable.requests.list() });
      }
      if (req.method === 'DELETE') {
        const writable = manager.writableContext(ctx);
        await writable.requests.remove(id);
        manager.requestsChanged(writable);
        return sendJson(res, 200, { deleted: true, requests: writable.requests.list() });
      }
      res.setHeader('Allow', 'PATCH, DELETE, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`);
    }
    // Legacy routes (V0.5 notes, V0.6 verify): the current web app does not call them; kept for
    // older clients and marked deprecated. Changes for an AI go through /api/requests.
    if (/^\/api\/boards\/[^/]+\/nodes\/[^/]+\/(verify|notes)(\/|$)/.test(pathname)) {
      res.setHeader('Deprecation', 'true');
      res.setHeader('Link', '</api/requests>; rel="successor-version"');
    }
    const verify = /^\/api\/boards\/([^/]+)\/nodes\/([^/]+)\/verify\/?$/.exec(pathname);
    if (verify) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        throw new HttpError(405, `Method ${req.method} not allowed`);
      }
      manager.assertProject(ctx, searchParams.get('project_id'));
      const [boardId, nodeId] = [decode(verify[1]), decode(verify[2])];
      const writable = manager.writableContext(ctx);
      const head = writable.dir ? (await readGitState(writable.dir, [])).head : null;
      const { value: node, board } = await notes.verify(writable, boardId, nodeId, head);
      const freshness = writable.freshness.node_freshness[`${boardId}:${nodeId}`] ?? null;
      return sendJson(res, 200, { node, board, freshness });
    }
    const noteRoute = matchNoteRoute(pathname);
    if (noteRoute) {
      manager.assertProject(ctx, searchParams.get('project_id'));
      return handleNotes(req, res, noteRoute, ctx);
    }
    sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
  }

  async function handleNotes(req: IncomingMessage, res: ServerResponse, r: NoteRoute, ctx: ProjectContext): Promise<void> {
    if (r.noteId === undefined && req.method === 'POST') {
      const writable = manager.writableContext(ctx);
      const body = await readBody(req);
      const { value: note, board } = await notes.add(writable, r.boardId, r.nodeId, validateNoteText(body.text));
      return sendJson(res, 201, { note, board });
    }
    if (r.noteId !== undefined && req.method === 'PATCH') {
      const writable = manager.writableContext(ctx);
      const patch = validateNotePatch(await readBody(req));
      const { value: note, board } = await notes.update(writable, r.boardId, r.nodeId, r.noteId, patch);
      return sendJson(res, 200, { note, board });
    }
    if (r.noteId !== undefined && req.method === 'DELETE') {
      const writable = manager.writableContext(ctx);
      const { board } = await notes.remove(writable, r.boardId, r.nodeId, r.noteId);
      return sendJson(res, 200, { deleted: true, board });
    }
    res.setHeader('Allow', r.noteId === undefined ? 'POST, OPTIONS' : 'PATCH, DELETE, OPTIONS');
    return sendJson(res, 405, { error: `Method ${req.method} not allowed` });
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
    const address = server.address();
    if (address && typeof address === 'object') port = address.port;
    const shown = LOOPBACK.has(HOST) ? 'localhost' : HOST;
    const ctx = manager.active();
    console.log(`[server] project   : ${ctx.name}${ctx.dir ? ` (${ctx.dir})` : ''}`);
    console.log(`[server] data file : ${ctx.store.filePath || '(memory)'}`);
    console.log(`[server] projects  : ${manager.projects().map((p) => p.project_id).join(', ')}`);
    console.log(`[server] REST      : http://${shown}:${port}/api/boards`);
    console.log(`[server] MCP       : http://${shown}:${port}/mcp`);
    console.log(`[server] WebSocket : ws://${shown}:${port}/ws`);
    console.log(`[server] watcher   : ${ctx.watcher ? `polling every ${ctx.watcher.intervalMs} ms` : 'off'}`);
    // Start only after binding so a port clash exits before any git/ps child is spawned.
    manager.start();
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
    await Promise.allSettled([manager.stop(), hub.close(), mcp.closeAll()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

function errorStatus(err: unknown): number | null {
  if (err instanceof HttpError) return err.status;
  if (err instanceof FileAccessError) return err.status;
  if (err instanceof ProjectError) return err.status;
  if (err instanceof ReadOnlyError) return 403;
  if (err instanceof NoteError) return err.status;
  if (err instanceof RequestError) return err.status;
  if (err instanceof RunError) return err.status;
  if (err instanceof StoreError) return 400;
  return null;
}

function readOptions(params: URLSearchParams): ReadOptions {
  const opts: ReadOptions = {};
  const around = params.get('around_line');
  const context = params.get('context');
  const text = params.get('text');
  const symbol = params.get('symbol');
  if (around && /^\d+$/.test(around)) opts.around_line = Number(around);
  if (context && /^\d+$/.test(context)) opts.context = Number(context);
  if (text) opts.text = text;
  if (symbol) opts.symbol = symbol;
  return opts;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, 'Malformed URL encoding');
  }
}

interface NoteRoute {
  boardId: string;
  nodeId: string;
  noteId?: string;
}

/** /api/boards/:boardId/nodes/:nodeId/notes[/:noteId], with URL-decoded ids. */
function matchNoteRoute(pathname: string): NoteRoute | null {
  const m = /^\/api\/boards\/([^/]+)\/nodes\/([^/]+)\/notes(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!m) return null;
  try {
    const [boardId, nodeId, noteId] = [m[1], m[2], m[3]].map((s) => (s === undefined ? undefined : decodeURIComponent(s)));
    return { boardId: boardId!, nodeId: nodeId!, ...(noteId !== undefined ? { noteId } : {}) };
  } catch {
    return null; // malformed percent-encoding
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    throw new HttpError(400, 'Body must be valid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object');
  return body as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`Invalid PORT: ${raw}`);
  return n;
}

main().catch((err) => {
  console.error('[server] startup failed:', err);
  process.exit(1);
});
