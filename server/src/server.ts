import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { FileAccessError, type ReadOptions } from './files.js';
import path from 'node:path';
import { HttpPolicy, applySecurityHeaders, assertLoopbackBind, parseDevOrigins, sendError } from './httpPolicy.js';
import { DaemonFiles, type DaemonState } from './daemon.js';
import { McpHttpHandler, readJsonBody } from './mcpHttp.js';
import { NoteError, NotesService, validateNotePatch, validateNoteText } from './notes.js';
import { readGitState } from './freshness.js';
import { optionsFromEnv, ProjectError, ProjectManager, type Lease, type ProjectContext, type ServerMode } from './projects.js';

import { DEFAULT_LIMIT, search } from './search.js';
import { fileDiff } from './diff.js';
import { RequestError, validateNewRequest, validateRequestPatch } from './requests.js';
import { RunError, validateFinish, validateNewRun, validateSpan } from './runs.js';
import { ReadOnlyError, StoreError } from './store.js';
import { StaticWeb } from './staticWeb.js';
import { createMcpServer } from './tools.js';
import { PROTOCOL_VERSION, STATE_SCHEMA, GLASSPIPE_VERSION } from './version.js';
import { WsHub } from './wsHub.js';

export interface StartServerOptions {
  host?: string;
  /** 0 picks a free port (tests). */
  port?: number;
  stateRoot?: string;
  webRoot?: string | null;
  mode?: ServerMode;
  version?: string;
  /** Daemon: explicit startup directory (the only project registered at startup). */
  initialDir?: string;
  devOrigins?: string[];
  /** Overrides PIPELINE_* for embedding / tests. */
  manager?: ConstructorParameters<typeof ProjectManager>[0];
  /** Daemon: called once a drain (control `drain` / `stop`) has fully completed. */
  onDrained?: () => void;
  /** Daemon: called when a drain could not complete (the daemon keeps running and its lock). */
  onDrainFailed?: (err: Error) => void;
}

/** In-flight requests get this long to finish during a drain (CLI waits 10 s overall). */
const DRAIN_TIMEOUT_MS = 8000;

export interface RunningServer {
  readonly port: number;
  readonly host: string;
  readonly mode: ServerMode;
  readonly instanceId: string;
  readonly url: string;
  readonly state: () => DaemonState;
  readonly manager: ProjectManager;
  readonly daemon: DaemonFiles | null;
  drain(): Promise<void>;
  close(): Promise<void>;
}

/** Error carrying an HTTP status; every route maps known errors through this. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * Starts the HTTP server. Importing this module never listens.
 *
 * Legacy mode is the old single-active behavior (`node dist/index.js` tests) with the old
 * CORS headers, an active project chosen at startup and endpoints that default to it.
 * Daemon mode is the shared single-port service: explicit project selection, static hosting
 * and (in `main.ts`) the state root lock, daemon.json and control.sock.
 */
/**
 * The one effective configuration: environment defaults, then `opts.manager`, then the
 * explicit top-level options. Both layers always agree on the mode.
 */
export function resolveServerConfig(opts: StartServerOptions = {}, env: NodeJS.ProcessEnv = process.env) {
  const mode: ServerMode = opts.mode ?? opts.manager?.mode ?? (env.GLASSPIPE_MODE === 'daemon' ? 'daemon' : 'legacy');
  if (opts.mode && opts.manager?.mode && opts.mode !== opts.manager.mode) {
    throw new ConfigError(`startServer: mode "${opts.mode}" conflicts with manager.mode "${opts.manager.mode}"`);
  }
  const host = opts.host ?? env.HOST ?? '127.0.0.1';
  if (mode === 'daemon') {
    try {
      assertLoopbackBind(host);
    } catch (err) {
      throw new ConfigError((err as Error).message);
    }
  }
  const port = opts.port ?? (env.PORT ? Number(env.PORT) : 3100);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError(`Invalid port: ${env.PORT ?? opts.port}`);
  const manager: ConstructorParameters<typeof ProjectManager>[0] = {
    ...optionsFromEnv(env, mode),
    ...(opts.manager ?? {}),
    ...(opts.stateRoot !== undefined ? { stateRoot: path.resolve(opts.stateRoot) } : {}),
    ...(opts.initialDir !== undefined ? { initialDir: path.resolve(opts.initialDir) } : {}),
    mode,
  };
  return { mode, host, port, manager, devOrigins: opts.devOrigins ?? parseDevOrigins(env.GLASSPIPE_DEV_ORIGINS) };
}

/** Invalid startup configuration (CLI exit code 2). */
export class ConfigError extends Error {
  readonly exitCode = 2;
}

/** Exit code for a startup failure: 2 configuration, 4 instance / port conflict, 7 anything else. */
export function startupExitCode(err: unknown): 2 | 4 | 7 {
  const e = err as { exitCode?: unknown; code?: unknown };
  if (e?.exitCode === 2 || e?.exitCode === 4) return e.exitCode;
  if (e?.code === 'EADDRINUSE') return 4;
  return 7;
}

export async function startServer(opts: StartServerOptions = {}): Promise<RunningServer> {
  const config = resolveServerConfig(opts);
  const { mode, host } = config;
  const requestedPort = config.port;
  const version = opts.version ?? GLASSPIPE_VERSION;
  const policy = new HttpPolicy(mode, config.devOrigins);

  let port = requestedPort;
  const statics = new StaticWeb(opts.webRoot);

  const manager = new ProjectManager(config.manager, {
    onSnapshot: (ctx) => hub.broadcastSnapshot(ctx),
    onActivity: (ctx, activity) => hub.broadcastActivity(ctx, activity),
    onBoardUpdated: (event, ctx, update) => hub.broadcast(event, ctx, update),
    onRequestsUpdated: (ctx) => hub.broadcastRequests(ctx),
    onRunsUpdated: (ctx) => hub.broadcastRuns(ctx),
    onEvicted: (ctx) => hub.forget(ctx),
  });
  const hub = new WsHub(manager);
  const notes = new NotesService(manager);

  const instanceId = manager.instanceId;
  let state: DaemonState = 'starting';
  let draining: Promise<void> | null = null;
  /** Finite REST / MCP requests in flight (not WS or SSE streams): drain waits for zero. */
  let inflight = 0;
  const inflightIdle: Array<() => void> = [];
  const done = () => {
    inflight--;
    if (inflight === 0) for (const f of inflightIdle.splice(0)) f();
  };

  const mcp = new McpHttpHandler({
    createServer: (scope) => createMcpServer(manager, { ...scope, version }),
    allowedHosts: mode === 'daemon' ? policy.allowedHosts() : [],
    allowedHostsFn: mode === 'daemon' ? () => policy.allowedHosts() : undefined,
    onClientInitialized:
      mode === 'legacy'
        ? (name) => {
            if (manager.noteMcpClient(name)) hub.broadcastSnapshot(manager.active());
          }
        : undefined,
    strictSessions: mode === 'daemon',
    projectLeases:
      mode === 'daemon'
        ? {
            lease: (ctx) => manager.lease(ctx, 'mcp'),
            attach: (ctx, session, name) => manager.mcpAttach(ctx, session, name),
            detach: (ctx, session) => manager.mcpDetach(ctx, session),
          }
        : undefined,
  });

  // Daemon: own the state root before binding or reading it (one writer per root).
  const files = mode === 'daemon' ? new DaemonFiles(manager.stateRoot, instanceId) : null;
  if (files) {
    files.prepareRoot();
    await files.acquireLock();
  }
  if (mode === 'legacy') {
    await manager.init();
    await manager.loadSummaries();
  }

  const server = createServer((req, res) => {
    // Finite requests are counted from the first byte; streams (MCP SSE GET) are not.
    const finite = !(req.method === 'GET' && (req.url ?? '').startsWith('/mcp'));
    if (finite) {
      inflight++;
      let counted = true;
      const end = () => {
        if (!counted) return;
        counted = false;
        done();
      };
      res.once('finish', end);
      res.once('close', end);
    }
    void handleHttp(req, res).catch((err) => {
      const info = errorInfo(err);
      if (info) {
        const body: Record<string, unknown> = { error: info.message, code: info.code };
        if (info.projectId) body.project_id = info.projectId;
        if (info.status === 503) body.retryable = true;
        if (info.status === 503 && info.code === 'DAEMON_DRAINING') res.setHeader('Retry-After', '2');
        return sendJson(res, info.status, body);
      }
      console.error('[http] unhandled error', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error', code: 'INTERNAL' });
      else res.end();
    });
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (mode === 'daemon') applySecurityHeaders(res);
    const decision = policy.check(req);
    if (mode === 'legacy') policy.applyCors(res, decision);
    if (!decision.ok) {
      if (mode === 'legacy') return sendJson(res, decision.status ?? 403, { error: decision.error });
      return sendError(res, decision.status ?? 403, decision.code ?? 'ACCESS_DENIED', decision.error ?? 'Forbidden');
    }
    if (mode === 'daemon') policy.applyCors(res, decision);
    const bodyType = policy.checkBodyType(req);
    if (bodyType) {
      if (mode === 'legacy') return sendJson(res, bodyType.status ?? 415, { error: bodyType.error });
      return sendError(res, bodyType.status ?? 415, bodyType.code ?? 'UNSUPPORTED_MEDIA_TYPE', bodyType.error ?? 'Unsupported media type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    // Daemon: judge the raw request path before WHATWG URL normalization folds "..",
    // "%2e%2e" or malformed escapes into an innocent-looking pathname.
    if (mode === 'daemon') {
      const bad = rawPathProblem(req.url ?? '/');
      if (bad) return sendError(res, bad.status, bad.code, bad.error);
    }
    const url = new URL(req.url ?? '/', 'http://glasspipe.local');
    const { pathname, searchParams } = url;

    if (mode === 'daemon' && state !== 'ready' && pathname !== '/health') {
      // Starting: only /health answers. Draining: in-flight work finishes, new calls are refused.
      const startingUp = state === 'starting';
      return sendError(
        res,
        503,
        startingUp ? 'DAEMON_STARTING' : 'DAEMON_DRAINING',
        startingUp ? 'Glasspipe is starting; retry shortly' : 'Glasspipe is draining for a restart; retry shortly',
        { retryable: true, headers: { 'Retry-After': '2' } },
      );
    }
    if (pathname === '/mcp') return mcp.handle(req, res, mcpScope(searchParams));
    if (pathname === '/ws') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET');
        if (mode === 'legacy') return sendJson(res, 405, { error: 'Method not allowed' });
        return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }
      if (mode === 'legacy') return sendJson(res, 426, { error: 'Upgrade required', upgrade: 'websocket' });
      return sendError(res, 426, 'NOT_FOUND', 'WebSocket endpoint: use an HTTP Upgrade (GET /ws?project_id=p)');
    }
    if (pathname.startsWith('/api/')) {
      if (mode === 'daemon') res.setHeader('Cache-Control', 'no-store');
      return apiRoute(req, res, pathname, searchParams);
    }
    if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) return health(res);
    if (pathname === '/health') {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      if (mode === 'legacy') return sendJson(res, 405, { error: 'Method not allowed' });
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }
    // Static web app (daemon). Legacy keeps its historical plain-text fallthrough.
    if (mode === 'daemon') {
      const result = await statics.handle(req, res, pathname);
      if (result === 'served') return;
      if (result === 'method_not_allowed') {
        res.setHeader('Allow', 'GET, HEAD');
        return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed', { headers: { Allow: 'GET, HEAD' } });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed', { headers: { Allow: 'GET, HEAD' } });
      }
      return sendError(res, 404, 'NOT_FOUND', 'Not found');
    }
    return apiRoute(req, res, pathname, searchParams);
  }

  function health(res: ServerResponse): void {
    if (mode === 'legacy') {
      const ctx = manager.active();
      return sendJson(res, 200, {
        ok: true,
        project_id: ctx.id,
        project_name: ctx.name,
        project_dir: ctx.dir,
        is_demo: ctx.isDemo,
        boards: ctx.store.boardIds(),
      });
    }
    const ready = state === 'ready';
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, ready ? 200 : 503, {
      ok: ready,
      service: 'glasspipe',
      version,
      protocol: PROTOCOL_VERSION,
      instance_id: instanceId,
      port,
      state,
    });
  }

  // ---------------------------------------------------------------------------
  // Project selector (docs/CONTRACT.md §7.2.2)
  // ---------------------------------------------------------------------------

  /** Reads `?project_id=`: absent means "default", empty or duplicated is a 400. */
  function queryProjectId(searchParams: URLSearchParams): string | null | undefined {
    const all = searchParams.getAll('project_id');
    if (all.length === 0) return undefined;
    if (all.length > 1) throw new HttpError(400, 'Only one project_id query parameter is allowed', 'INVALID_SELECTOR');
    if (!all[0]) throw new HttpError(400, 'project_id must not be empty', 'INVALID_SELECTOR');
    return all[0];
  }

  /**
   * Daemon: pins a lease for `required` project routes. Returns null when the route is
   * allowed to use the default project (GET /api/boards).
   */
  async function pin(searchParams: URLSearchParams, required: boolean): Promise<Lease | null> {
    if (mode === 'legacy') return null;
    if (state !== 'ready') throw new HttpError(503, 'Glasspipe is draining for a restart; retry shortly', 'DAEMON_DRAINING');
    const id = queryProjectId(searchParams);
    if (id === undefined) {
      if (required) throw new HttpError(400, 'project_id query parameter is required', 'PROJECT_REQUIRED');
      return null;
    }
    return manager.acquire(id, 'request');
  }

  function mcpScope(searchParams: URLSearchParams): { pinnedProjectId?: string } {
    const all = searchParams.getAll('project_id');
    if (all.length > 1) throw new HttpError(400, 'Only one project_id query parameter is allowed', 'INVALID_SELECTOR');
    if (all.length === 0) return {};
    if (!all[0]) throw new HttpError(400, 'project_id must not be empty', 'INVALID_SELECTOR');
    if (mode === 'legacy') return {};
    const id = all[0];
    try {
      const entry = manager.registry.get(id);
      if (id !== 'demo' && !entry) throw new HttpError(404, `Unknown project_id: ${id}`, 'PROJECT_UNKNOWN');
      if (entry && !manager.registry.isOnline(entry)) throw new HttpError(503, `Project "${id}" is offline`, 'PROJECT_OFFLINE');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, `Project "${id}" is offline`, 'PROJECT_OFFLINE');
    }
    return { pinnedProjectId: id };
  }

  // ---------------------------------------------------------------------------
  // REST routes
  // ---------------------------------------------------------------------------

  async function apiRoute(req: IncomingMessage, res: ServerResponse, pathname: string, searchParams: URLSearchParams): Promise<void> {
    if (mode === 'legacy') {
      const ctx = manager.active();
      if (pathname === '/health' && req.method === 'GET') return health(res);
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
      if (pathname === '/api/projects/rescan' && req.method === 'POST') return sendJson(res, 200, await manager.rescan());
      if (pathname === '/api/projects/resolve' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await manager.resolve({ project_id: body.project_id, project_dir: body.project_dir });
        return sendJson(res, r.created ? 201 : 200, r);
      }
    } else {
      // Every daemon API path gets the same single-value query check first.
      const queryId = queryProjectId(searchParams);
      if (pathname === '/api/projects' && req.method === 'GET') {
        const def = manager.defaultIdOrNull();
        return sendJson(res, 200, { default_project_id: def, active_project_id: def, projects: manager.projects() });
      }
      const selector = async () => {
        const body = await readBody(req);
        if (queryId !== undefined && body.project_id !== undefined && body.project_id !== queryId) {
          throw new ProjectError(409, 'Body project_id does not match the query', 'PROJECT_MISMATCH', String(queryId));
        }
        return { project_id: body.project_id ?? queryId, project_dir: body.project_dir };
      };
      if (pathname === '/api/projects/resolve' && req.method === 'POST') {
        // A first registration from a client may set the initial default preference.
        const r = await manager.resolve(await selector(), { initDefault: true });
        return sendJson(res, r.created ? 201 : 200, r);
      }
      if (pathname === '/api/projects/active' && req.method === 'POST') {
        res.setHeader('Deprecation', 'true');
        res.setHeader('Link', '</api/projects/resolve>; rel="successor-version"');
        // Deprecated: resolves only; never changes the default preference or other pages.
        const r = await manager.resolve(await selector(), { register: true, initDefault: false });
        const lease = await manager.acquire(r.project_id, 'request');
        try {
          const snap = manager.publishedSnapshot(lease.ctx);
          return sendJson(res, 200, { ...snap, project_id: r.project_id });
        } finally {
          lease.release();
        }
      }
      if (pathname === '/api/boards' && req.method === 'GET') {
        const id = queryId === undefined ? manager.defaultProjectId() : queryId;
        const lease = await manager.acquire(id, 'request');
        try {
          return sendJson(res, 200, manager.publishedSnapshot(lease.ctx));
        } finally {
          lease.release();
        }
      }
    }

    // Unknown API paths are a JSON 404 before any project selection.
    if (mode === 'daemon' && !isProjectRoute(pathname)) return sendError(res, 404, 'NOT_FOUND', `Not found: ${req.method} ${pathname}`);
    // All remaining project routes are pinned to one project for the whole request.
    const lease = await pin(searchParams, mode === 'daemon');
    try {
      const ctx = lease ? lease.ctx : manager.active();
      await projectRoute(req, res, pathname, searchParams, ctx);
    } finally {
      lease?.release();
    }
  }


  async function projectRoute(req: IncomingMessage, res: ServerResponse, pathname: string, searchParams: URLSearchParams, ctx: ProjectContext): Promise<void> {
    if (mode === 'legacy') {
      manager.assertProject(ctx, searchParams.get('project_id'));
    } else {
      ctx.lastUsed = Date.now();
    }
    if (pathname === '/api/activity' && req.method === 'GET') {
      return sendJson(res, 200, { project_id: ctx.id, activity: ctx.watcher?.current() ?? null });
    }
    if (pathname === '/api/projects/rescan' && req.method === 'POST') {
      if (mode === 'legacy') return sendJson(res, 200, await manager.rescan());
      const r = await manager.rescan(ctx);
      return sendJson(res, 200, { ...r, project_id: ctx.id });
    }
    if (pathname === '/api/search' && req.method === 'GET') {
      const q = searchParams.get('q') ?? '';
      const limit = Number(searchParams.get('limit') ?? DEFAULT_LIMIT);
      return sendJson(res, 200, {
        project_id: ctx.id,
        query: q,
        hits: search(q, ctx.store.boardsView(), ctx.coldStart, limit, ctx.freshness.node_freshness),
      });
    }
    if (pathname === '/api/file' && req.method === 'GET') {
      if (ctx.isDemo) throw new HttpError(404, 'Demo project has no local repository', 'NOT_FOUND');
      if (!ctx.files) throw new HttpError(404, 'No project directory configured', 'NOT_FOUND');
      return sendJson(res, 200, { project_id: ctx.id, ...(await ctx.files.read(searchParams.get('path') ?? '', readOptions(searchParams))) });
    }
    if (pathname === '/api/diff' && req.method === 'GET') {
      if (ctx.isDemo || !ctx.dir) throw new HttpError(404, 'Demo project has no local repository', 'NOT_FOUND');
      return sendJson(res, 200, { project_id: ctx.id, ...(await fileDiff(ctx.dir, searchParams.get('path') ?? '', searchParams.get('base'))) });
    }
    // Harness runs (docs/CONTRACT.md §6.2).
    if (pathname === '/api/runs' || pathname === '/api/runs/start') {
      if (pathname === '/api/runs' && req.method === 'GET') return sendJson(res, 200, { project_id: ctx.id, runs: manager.runsOf(ctx) });
      if (req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateNewRun(await readBody(req, mode === 'daemon' ? ctx : null), 'api');
        const run = await writable.runs.start(input);
        manager.runsChanged(writable);
        return sendJson(res, 201, { project_id: ctx.id, run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      res.setHeader('Allow', pathname === '/api/runs' ? 'GET, POST, OPTIONS' : 'POST, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
    }
    const runRoute = /^\/api\/runs\/([^/]+)(?:\/(spans|finish))?\/?$/.exec(pathname);
    if (runRoute) {
      const runId = decode(runRoute[1]);
      const action = runRoute[2];
      // Order: unsupported method (405) -> read-only demo (403) -> read-only session run (400).
      const allowed = action ? req.method === 'POST' : req.method === 'GET' || req.method === 'DELETE';
      if (!allowed) {
        res.setHeader('Allow', action ? 'POST, OPTIONS' : 'GET, DELETE, OPTIONS');
        throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
      }
      if (req.method !== 'GET') manager.writableContext(ctx);
      if (req.method !== 'GET' && runId.startsWith('session-')) {
        throw new HttpError(400, 'Runs from local AI sessions are captured automatically and cannot be changed or deleted', 'INVALID_INPUT');
      }
      if (!action && req.method === 'GET') {
        const run = manager.runsOf(ctx).find((r) => r.id === runId);
        if (!run) throw new HttpError(404, `Run "${runId}" not found`, 'NOT_FOUND');
        return sendJson(res, 200, { project_id: ctx.id, run });
      }
      if (!action && req.method === 'DELETE') {
        const writable = manager.writableContext(ctx);
        await writable.runs.remove(runId);
        manager.runsChanged(writable);
        return sendJson(res, 200, { project_id: ctx.id, deleted: true, runs: manager.runsOf(writable) });
      }
      if (action === 'spans' && req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateSpan(await readBody(req, mode === 'daemon' ? ctx : null), manager.projectRoots(writable));
        const { span, run } = await writable.runs.recordSpan(runId, input, writable.store.boardsView());
        manager.runsChanged(writable);
        return sendJson(res, 201, { project_id: ctx.id, span, run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      if (action === 'finish' && req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateFinish(await readBody(req, mode === 'daemon' ? ctx : null));
        const run = await writable.runs.finish(runId, input);
        manager.runsChanged(writable);
        return sendJson(res, 200, { project_id: ctx.id, run: manager.enrichRun(writable, run), runs: manager.runsOf(writable) });
      }
      res.setHeader('Allow', action ? 'POST, OPTIONS' : 'GET, DELETE, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
    }
    if (pathname === '/api/requests') {
      if (req.method === 'GET') return sendJson(res, 200, { project_id: ctx.id, requests: ctx.requests.list() });
      if (req.method === 'POST') {
        const writable = manager.writableContext(ctx);
        const input = validateNewRequest(await readBody(req, mode === 'daemon' ? ctx : null));
        const head = writable.dir ? (await readGitState(writable.dir, []).catch(() => null))?.head ?? null : null;
        const request = await writable.requests.create(input, writable.store.boardsView(), head);
        manager.requestsChanged(writable);
        return sendJson(res, 201, { project_id: ctx.id, request, requests: writable.requests.list() });
      }
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
    }
    const requestRoute = /^\/api\/requests\/([^/]+)\/?$/.exec(pathname);
    if (requestRoute) {
      const id = decode(requestRoute[1]);
      if (req.method === 'PATCH') {
        const writable = manager.writableContext(ctx);
        const patch = validateRequestPatch(await readBody(req, mode === 'daemon' ? ctx : null));
        const request = await writable.requests.update(id, patch);
        manager.requestsChanged(writable);
        return sendJson(res, 200, { project_id: ctx.id, request, requests: writable.requests.list() });
      }
      if (req.method === 'DELETE') {
        const writable = manager.writableContext(ctx);
        await writable.requests.remove(id);
        manager.requestsChanged(writable);
        return sendJson(res, 200, { project_id: ctx.id, deleted: true, requests: writable.requests.list() });
      }
      res.setHeader('Allow', 'PATCH, DELETE, OPTIONS');
      throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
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
        throw new HttpError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED');
      }
      const [boardId, nodeId] = [decode(verify[1]), decode(verify[2])];
      const writable = manager.writableContext(ctx);
      const head = writable.dir ? (await readGitState(writable.dir, [])).head : null;
      const { value: node, board } = await notes.verify(writable, boardId, nodeId, head);
      const freshness = writable.freshness.node_freshness[`${boardId}:${nodeId}`] ?? null;
      return sendJson(res, 200, { project_id: ctx.id, node, board, freshness });
    }
    const noteRoute = matchNoteRoute(pathname);
    if (noteRoute) return handleNotes(req, res, noteRoute, ctx);
    if (mode === 'daemon') return sendError(res, 404, 'NOT_FOUND', `Not found: ${req.method} ${pathname}`);
    sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}`, code: 'NOT_FOUND' });
  }

  async function handleNotes(req: IncomingMessage, res: ServerResponse, r: NoteRoute, ctx: ProjectContext): Promise<void> {
    if (r.noteId === undefined && req.method === 'POST') {
      const writable = manager.writableContext(ctx);
      const body = await readBody(req, mode === 'daemon' ? ctx : null);
      const { value: note, board } = await notes.add(writable, r.boardId, r.nodeId, validateNoteText(body.text));
      return sendJson(res, 201, { project_id: ctx.id, note, board });
    }
    if (r.noteId !== undefined && req.method === 'PATCH') {
      const writable = manager.writableContext(ctx);
      const patch = validateNotePatch(await readBody(req, mode === 'daemon' ? ctx : null));
      const { value: note, board } = await notes.update(writable, r.boardId, r.nodeId, r.noteId, patch);
      return sendJson(res, 200, { project_id: ctx.id, note, board });
    }
    if (r.noteId !== undefined && req.method === 'DELETE') {
      const writable = manager.writableContext(ctx);
      const { board } = await notes.remove(writable, r.boardId, r.nodeId, r.noteId);
      return sendJson(res, 200, { project_id: ctx.id, deleted: true, board });
    }
    res.setHeader('Allow', r.noteId === undefined ? 'POST, OPTIONS' : 'PATCH, DELETE, OPTIONS');
    return sendJson(res, 405, { error: `Method ${req.method} not allowed`, code: 'METHOD_NOT_ALLOWED' });
  }

  // ---------------------------------------------------------------------------
  // WebSocket upgrade
  // ---------------------------------------------------------------------------

  server.on('upgrade', (req, socket, head) => {
    let gone = false;
    const onGone = () => {
      gone = true;
    };
    // Keep an error listener on the raw upgrade socket so client TCP resets (e.g. Chrome
    // aborting a rejected 403/404 upgrade or mid-navigation) never crash the daemon process.
    socket.on('error', onGone);
    socket.once('close', onGone);
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://glasspipe.local');
      const refuse = (status: number, message: string, headers: Record<string, string> = {}) => {
        if (socket.writable && !socket.destroyed) {
          const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
          socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nCache-Control: no-store\r\n${extra}\r\n`);
        }
      };
      const decision = policy.check(req);
      if (!decision.ok) return refuse(decision.status ?? 403, 'Forbidden');
      if (mode === 'daemon' && rawPathProblem(req.url ?? '/')) return refuse(400, 'Bad Request');
      if (url.pathname !== '/ws') return refuse(404, 'Not Found');
      if (mode === 'legacy') return hub.handleUpgrade(req, socket, head);
      if (state !== 'ready') return refuse(503, 'Service Unavailable', { 'Retry-After': '2' });
      const all = url.searchParams.getAll('project_id');
      if (all.length > 1 || all[0] === '') return refuse(400, 'Bad Request');
      let id: string;
      try {
        id = all.length ? ProjectManager.checkId(all[0]) : manager.defaultProjectId();
      } catch (err) {
        const status = err instanceof ProjectError ? err.status : 400;
        return refuse(status, status === 503 ? 'Service Unavailable' : status === 404 ? 'Not Found' : 'Bad Request');
      }
      // The client may leave while a cold project loads: remember it, and release the lease
      // if it arrives after the socket is gone (handleProjectUpgrade releases otherwise).
      let lease: Lease;
      try {
        lease = await manager.acquire(id, 'ws');
      } catch (err) {
        const status = err instanceof ProjectError ? err.status : 400;
        return refuse(status, status === 503 ? 'Service Unavailable' : status === 404 ? 'Not Found' : 'Bad Request');
      }
      socket.off('close', onGone);
      if (gone || socket.destroyed || state !== 'ready') {
        lease.release();
        if (!gone) refuse(503, 'Service Unavailable', { 'Retry-After': '2' });
        return;
      }
      hub.handleProjectUpgrade(req, socket, head, lease);
    })().catch(() => socket.destroy());
  });

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  const startedAt = new Date().toISOString();
  const timers: NodeJS.Timeout[] = [];

  /** Undoes a failed start: listener, control socket, watchers/stores, lock. */
  async function rollback(): Promise<void> {
    for (const t of timers) clearTimeout(t);
    server.closeAllConnections();
    await new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve()));
    await files?.stopControl().catch(() => undefined);
    await manager.stop().catch(() => undefined);
    await hub.close().catch(() => undefined);
    await mcp.closeAll().catch(() => undefined);
    files?.cleanup();
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedPort, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    await rollback();
    throw err;
  }
  const address = server.address();
  if (address && typeof address === 'object') port = address.port;
  policy.setPort(port);
  const shown = host === '127.0.0.1' || host === '::1' ? 'localhost' : host;
  const origin = `http://127.0.0.1:${port}`;
  manager.setPublicOrigin(origin);

  const running: RunningServer = {
    port,
    host,
    mode,
    instanceId,
    url: origin,
    state: () => state,
    manager,
    daemon: null,
    drain: () => drain(),
    close: () => close(),
  };

  if (mode === 'legacy') {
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
    state = 'ready';
    (running as { close: () => Promise<void> }).close = (running as { drain: () => Promise<void> }).drain = async () => {
      if (draining) return draining;
      draining = (async () => {
        server.close();
        server.closeAllConnections();
        await Promise.allSettled([manager.stop(), hub.close(), mcp.closeAll()]);
      })();
      return draining;
    };
    return running;
  }

  // ---------------------------------------------------------------------------
  // Daemon: bound and answering /health ("starting"); now registry, control, metadata
  // ---------------------------------------------------------------------------

  if (!files) throw new Error('unreachable: daemon without state files');
  try {
    await manager.init();
    // Summaries are only a listing convenience: they must not hold the hot path.
    void manager.loadSummaries().catch(() => undefined);
    await files.startControl({
      // Fixed, compact fields only: the CLI reads at most 16 KB.
      status: () => ({
        state,
        pid: process.pid,
        host,
        port,
        version,
        protocol: PROTOCOL_VERSION,
        state_schema: STATE_SCHEMA,
        instance_id: instanceId,
        started_at: startedAt,
        ws_clients: hub.clientCount,
        mcp_sessions: mcp.sessionCount,
        projects_loaded: manager.loadedCount,
      }),
      // Diagnostics for tests: at most 200 projects, ids and counts only.
      diag: () => ({
        projects: Object.fromEntries(Object.entries(manager.watchSummary()).slice(0, 200)),
        ws_by_project: hub.counts(),
        mcp_by_project: mcp.projectSessionCounts(),
        inflight,
      }),
      drain: () => {
        void drain().then(
          () => opts.onDrained?.(),
          (err) => {
            console.error(`[daemon] drain did not complete: ${(err as Error).message}`);
            opts.onDrainFailed?.(err as Error);
          },
        );
      },
    });
    (running as { daemon: DaemonFiles | null }).daemon = files;
    files.writeMeta({
      pid: process.pid,
      host,
      port,
      version,
      protocol: PROTOCOL_VERSION,
      state_schema: STATE_SCHEMA,
      instance_id: instanceId,
      started_at: startedAt,
    });
  } catch (err) {
    await rollback();
    throw err;
  }
  state = 'ready';
  console.log(`[daemon] ready ${origin} (${manager.stateRoot})`);

  return running;

  /**
   * Graceful drain (docs/CONTRACT.md §7.1.4): new project operations get 503 DAEMON_DRAINING,
   * in-flight ones finish (bounded wait), then watchers stop, every store is flushed, WS
   * clients get 1012, MCP sessions and HTTP close, and lifecycle files of this instance are
   * removed. Idempotent; never kills anything.
   */
  function drain(): Promise<void> {
    if (draining) return draining;
    state = 'draining';
    draining = (async () => {
      // 1. Admission is closed (state !== 'ready'); wait for every finite request already
      //    admitted, then for registrations, context opens, first scans and derive queues.
      const deadline = Date.now() + DRAIN_TIMEOUT_MS;
      const waitRequests = new Promise<void>((resolve) => (inflight === 0 ? resolve() : inflightIdle.push(resolve)));
      const timeout = new Promise<'timeout'>((resolve) => {
        const t = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
        t.unref();
      });
      if ((await Promise.race([waitRequests.then(() => 'ok' as const), timeout])) === 'timeout') {
        // Not drained: keep the lock and the files, report it, stay in "draining".
        throw new Error(`${inflight} request(s) still running after ${DRAIN_TIMEOUT_MS} ms`);
      }
      // 2. Stop watchers and flush all three stores of every project (throws if a flush fails).
      await manager.stop();
      // 3. Streams: WS clients get 1012, MCP sessions end.
      await hub.close();
      await mcp.closeAll();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      const force = setTimeout(() => server.closeAllConnections(), 1000);
      force.unref();
      await closed;
      clearTimeout(force);
      // 4. Only now give up ownership of the state root.
      await files?.stopControl();
      files?.cleanup();
    })();
    // A failed drain can be retried by a later control command.
    draining.catch(() => {
      draining = null;
    });
    return draining;
  }

  function close(): Promise<void> {
    return drain();
  }
}

// -----------------------------------------------------------------------------
// Shared helpers
// -----------------------------------------------------------------------------

function errorInfo(err: unknown): { status: number; message: string; code: string; projectId?: string } | null {
  if (err instanceof HttpError) return { status: err.status, message: err.message, code: err.code ?? (err.status === 404 ? 'NOT_FOUND' : 'INVALID_INPUT') };
  if (err instanceof FileAccessError) {
    const code = err.status === 404 ? 'NOT_FOUND' : err.status === 403 ? 'ACCESS_DENIED' : err.status === 500 ? 'INTERNAL' : 'INVALID_INPUT';
    return { status: err.status, message: err.message, code };
  }
  if (err instanceof ProjectError) return { status: err.status, message: err.message, code: err.code, projectId: err.projectId };
  if (err instanceof ReadOnlyError) return { status: 403, message: err.message, code: 'DEMO_READ_ONLY' };
  if (err instanceof NoteError) return { status: err.status, message: err.message, code: err.status === 404 ? 'NOT_FOUND' : 'INVALID_INPUT' };
  if (err instanceof RequestError) return { status: err.status, message: err.message, code: err.code ?? statusCode(err.status, 'REQUEST_STATE_CONFLICT') };
  if (err instanceof RunError) return { status: err.status, message: err.message, code: err.code ?? statusCode(err.status, 'REQUEST_STATE_CONFLICT') };
  if (err instanceof StoreError) return { status: 400, message: err.message, code: 'INVALID_INPUT' };
  return null;
}

/** Machine code for a store error without its own code. */
function statusCode(status: number, conflict: string): string {
  if (status === 404) return 'NOT_FOUND';
  if (status === 403) return 'ACCESS_DENIED';
  if (status === 409) return conflict;
  return 'INVALID_INPUT';
}

/**
 * Daemon: problems in the raw request target, before URL normalization (docs/CONTRACT.md
 * §7.1.3): malformed percent-encoding, "." / ".." segments (also encoded), encoded "/" or
 * "\\", NUL, backslashes, hidden segments and source maps. The query string is not judged.
 */
export function rawPathProblem(target: string): { status: number; code: string; error: string } | null {
  const q = target.indexOf('?');
  const raw = q >= 0 ? target.slice(0, q) : target;
  if (!raw.startsWith('/')) return { status: 400, code: 'INVALID_INPUT', error: 'Malformed request path' };
  if (/%(?![0-9A-Fa-f]{2})/.test(raw)) return { status: 400, code: 'INVALID_INPUT', error: 'Malformed URL encoding' };
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { status: 400, code: 'INVALID_INPUT', error: 'Malformed URL encoding' };
  }
  if (/%2f|%5c|%00/i.test(raw) || decoded.includes('\0') || decoded.includes('\\')) {
    return { status: 400, code: 'INVALID_INPUT', error: 'Malformed request path' };
  }
  const segments = decoded.split('/').slice(1);
  if (segments.some((seg) => seg === '.' || seg === '..')) return { status: 403, code: 'ACCESS_DENIED', error: 'Path traversal is not allowed' };
  // API ids may contain dots, never a leading one; static files: no dotfiles, no maps.
  if (segments.some((seg) => seg.startsWith('.'))) return { status: 404, code: 'NOT_FOUND', error: 'Not found' };
  if (!decoded.startsWith('/api/') && /\.map$/i.test(decoded)) return { status: 404, code: 'NOT_FOUND', error: 'Not found' };
  return null;
}

const PROJECT_ROUTES = [
  /^\/api\/(activity|search|file|diff|requests|runs)\/?$/,
  /^\/api\/projects\/rescan\/?$/,
  /^\/api\/runs\/[^/]+(\/(spans|finish))?\/?$/,
  /^\/api\/requests\/[^/]+\/?$/,
  /^\/api\/boards\/[^/]+\/nodes\/[^/]+\/(verify|notes(\/[^/]+)?)\/?$/,
];

/** True for the project-scoped REST paths (any method; the route decides 405). */
function isProjectRoute(pathname: string): boolean {
  return PROJECT_ROUTES.some((re) => re.test(pathname));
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
    throw new HttpError(400, 'Malformed URL encoding', 'INVALID_SELECTOR');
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

/**
 * Daemon: a body may repeat the project selector; when it does it must name the same
 * project as the query (the query alone selects). Conflicts fail before any write.
 */
function checkBodySelector(body: Record<string, unknown>, ctx: ProjectContext | null): void {
  if (!ctx || body.project_id === undefined || body.project_id === null) return;
  if (body.project_id !== ctx.id) {
    throw new ProjectError(409, `Body project_id "${String(body.project_id)}" does not match ?project_id="${ctx.id}"`, 'PROJECT_MISMATCH', ctx.id);
  }
}

async function readBody(req: IncomingMessage, ctx: ProjectContext | null = null): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if ((err as Error).message === 'too_large') throw new HttpError(413, 'Request body too large', 'PAYLOAD_TOO_LARGE');
    throw new HttpError(400, 'Body must be valid JSON', 'INVALID_INPUT');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object', 'INVALID_INPUT');
  checkBodySelector(body as Record<string, unknown>, ctx);
  return body as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
