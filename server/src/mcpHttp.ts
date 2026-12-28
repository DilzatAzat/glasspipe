import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { Lease, ProjectContext } from './projects.js';
import type { McpScope } from './tools.js';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 200;

interface Session {
  id: string;
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
  pinnedProjectId?: string;
  /** Projects this session used: one watcher lease each, released when the session ends. */
  leases: Map<string, Lease>;
  closed: boolean;
}

export interface McpHttpOptions {
  createServer: (scope: McpScope) => McpServer;
  /** Host header values accepted by DNS-rebinding protection. Empty disables the check. */
  allowedHosts: string[];
  /** Computed per request instead of allowedHosts, e.g. when the port is only known after listen. */
  allowedHostsFn?: () => string[];
  /** Legacy: called with clientInfo.name once a session's initialize handshake completes. */
  onClientInitialized?: (clientName: string | undefined) => void;
  /**
   * Daemon: per-project presence. A session that first uses a project takes a lease on it;
   * every lease is released on DELETE, close, idle sweep, eviction and shutdown.
   */
  projectLeases?: {
    lease: (ctx: ProjectContext) => Lease;
    attach: (ctx: ProjectContext, sessionId: string, clientName: string | undefined) => void;
    detach: (ctx: ProjectContext, sessionId: string) => void | Promise<void>;
  };
  /**
   * Daemon: a request carrying an unknown or expired mcp-session-id gets 404 (re-initialize)
   * instead of a throwaway stateless server.
   */
  strictSessions?: boolean;
}

export interface McpRequestScope {
  /** Validated project of `/mcp?project_id=p`. */
  pinnedProjectId?: string;
}

/**
 * Streamable HTTP endpoint with sessions plus a stateless fallback for calls without a
 * session id (docs/CONTRACT.md §3, §7.2.4).
 *
 * - `initialize` (no session header) opens a new session; its id is returned in `mcp-session-id`.
 * - Requests carrying a known session id are routed to that session.
 * - Legacy: any other POST is served by a throwaway stateless transport, so plain curl calls
 *   and clients holding stale ids keep working.
 * - Daemon: an unknown session id is a 404; only requests without a session id fall back to
 *   a stateless server, and those never leave a presence mark.
 */
export class McpHttpHandler {
  private readonly sessions = new Map<string, Session>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly opts: McpHttpOptions) {
    this.sweeper = setInterval(() => this.sweepIdle(), 60_000);
    this.sweeper.unref();
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  async handle(req: IncomingMessage, res: ServerResponse, scope: McpRequestScope = {}): Promise<void> {
    const sessionId = headerValue(req, 'mcp-session-id');
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (session && scope.pinnedProjectId !== undefined && scope.pinnedProjectId !== session.pinnedProjectId) {
      return sendRpcError(res, 409, -32002, 'This MCP session is bound to another project; initialize a new session for that project.');
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!session) return sendRpcError(res, 404, -32001, 'Session not found. Send initialize to start a new session.');
      session.lastSeen = Date.now();
      if (req.method === 'DELETE') {
        await this.releaseLeases(session);
        res.once('finish', () => void this.endSession(session));
      }
      return session.transport.handleRequest(req, res);
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
      return sendRpcError(res, 405, -32000, 'Method not allowed.');
    }
    if (sessionId && !session && this.opts.strictSessions) {
      return sendRpcError(res, 404, -32001, 'Session not found or expired. Send initialize to start a new session.');
    }

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const tooLarge = (err as Error).message === 'too_large';
      return sendRpcError(res, tooLarge ? 413 : 400, -32700, tooLarge ? 'Request body too large' : 'Parse error: invalid JSON');
    }
    normalizeAccept(req);

    if (session) {
      session.lastSeen = Date.now();
      return session.transport.handleRequest(req, res, body);
    }
    if (!sessionId && containsInitialize(body)) {
      return this.startSession(req, res, body, scope);
    }
    return this.handleStateless(req, res, body, scope);
  }

  /** Ends every session and releases their project leases. */
  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    const all = [...this.sessions.values()];
    await Promise.allSettled(all.map((s) => this.endSession(s)));
  }

  /** Sessions per project id (status / tests). */
  projectSessionCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.sessions.values()) for (const id of s.leases.keys()) out[id] = (out[id] ?? 0) + 1;
    return out;
  }

  private async startSession(req: IncomingMessage, res: ServerResponse, body: unknown, scope: McpRequestScope): Promise<void> {
    if (this.sessions.size >= MAX_SESSIONS) this.evictOldest();
    const holder: { session?: Session } = {};
    const server = this.opts.createServer({
      ...(scope.pinnedProjectId !== undefined ? { pinnedProjectId: scope.pinnedProjectId } : {}),
      ...(this.opts.projectLeases ? { touch: (ctx: ProjectContext) => this.touch(holder.session, ctx) } : {}),
    });
    this.trackClient(server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      ...this.rebindingOptions(),
      onsessioninitialized: (id) => {
        const s: Session = { id, transport, server, lastSeen: Date.now(), leases: new Map(), closed: false };
        if (scope.pinnedProjectId !== undefined) s.pinnedProjectId = scope.pinnedProjectId;
        holder.session = s;
        this.sessions.set(id, s);
      },
    });
    transport.onclose = () => {
      if (holder.session) void this.endSession(holder.session);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  private async handleStateless(req: IncomingMessage, res: ServerResponse, body: unknown, scope: McpRequestScope): Promise<void> {
    // No touch: a one-off call never marks a project as having a connected client.
    const server = this.opts.createServer(scope.pinnedProjectId !== undefined ? { pinnedProjectId: scope.pinnedProjectId } : {});
    if (!this.opts.projectLeases) this.trackClient(server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      ...this.rebindingOptions(),
    });
    res.on('close', () => {
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  /** First use of a project by a session: lease (keeps its watcher) + presence. */
  private touch(session: Session | undefined, ctx: ProjectContext): void {
    const pl = this.opts.projectLeases;
    if (!pl || !session || session.closed) return;
    const held = session.leases.get(ctx.id);
    if (held && held.ctx === ctx) return;
    if (held) {
      pl.detach(held.ctx, session.id);
      held.release();
    }
    session.leases.set(ctx.id, pl.lease(ctx));
    let name: string | undefined;
    try {
      name = session.server.server.getClientVersion()?.name;
    } catch {
      name = undefined;
    }
    pl.attach(ctx, session.id, name);
  }

  private async releaseLeases(s: Session): Promise<void> {
    const pl = this.opts.projectLeases;
    const leases = [...s.leases.values()];
    s.leases.clear();
    const pending: Array<void | Promise<void>> = [];
    for (const lease of leases) {
      if (pl) pending.push(pl.detach(lease.ctx, s.id));
      lease.release();
    }
    await Promise.allSettled(pending);
  }

  private async endSession(s: Session): Promise<void> {
    if (s.closed) return;
    s.closed = true;
    this.sessions.delete(s.id);
    await this.releaseLeases(s);
    await s.server.close().catch(() => undefined);
  }

  /** Legacy: reports the client name after initialize (stateless calls with initialize count too). */
  private trackClient(server: McpServer): void {
    const notify = this.opts.onClientInitialized;
    if (!notify) return;
    const previous = server.server.oninitialized;
    server.server.oninitialized = () => {
      previous?.();
      try {
        notify(server.server.getClientVersion()?.name);
      } catch (err) {
        console.warn('[mcp] client tracking failed:', (err as Error).message);
      }
    };
  }

  private rebindingOptions() {
    const hosts = this.opts.allowedHostsFn ? this.opts.allowedHostsFn() : this.opts.allowedHosts;
    return hosts.length > 0 ? { enableDnsRebindingProtection: true, allowedHosts: hosts } : {};
  }

  private sweepIdle(): void {
    const cutoff = Date.now() - SESSION_IDLE_MS;
    for (const s of this.sessions.values()) {
      if (s.lastSeen < cutoff) void this.endSession(s);
    }
  }

  private evictOldest(): void {
    let oldest: Session | undefined;
    for (const s of this.sessions.values()) {
      if (!oldest || s.lastSeen < oldest.lastSeen) oldest = s;
    }
    if (oldest) void this.endSession(oldest);
  }
}

function containsInitialize(body: unknown): boolean {
  return Array.isArray(body) ? body.some((m) => isInitializeRequest(m)) : isInitializeRequest(body);
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * The transport requires POST requests to accept both application/json and
 * text/event-stream. Fill in whichever is missing so bare `curl -d` calls work;
 * responses are JSON either way because enableJsonResponse is on.
 */
function normalizeAccept(req: IncomingMessage): void {
  const current = headerValue(req, 'accept') ?? '';
  const missing = ['application/json', 'text/event-stream'].filter((t) => !current.includes(t));
  if (missing.length === 0) return;
  const value = [current, ...missing].filter(Boolean).join(', ');
  req.headers.accept = value;
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i].toLowerCase() === 'accept') raw.splice(i, 2);
  }
  raw.push('Accept', value);
}

export function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        reject(new Error('too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}
