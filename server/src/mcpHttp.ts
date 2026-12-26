import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 200;

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
}

export interface McpHttpOptions {
  createServer: () => McpServer;
  /** Host header values accepted by DNS-rebinding protection. Empty disables the check. */
  allowedHosts: string[];
  /** Computed per request instead of allowedHosts, e.g. when the port is only known after listen. */
  allowedHostsFn?: () => string[];
  /** Called with clientInfo.name once a session's initialize handshake completes. */
  onClientInitialized?: (clientName: string | undefined) => void;
}

/**
 * Streamable HTTP endpoint with sessions plus a stateless fallback.
 *
 * - `initialize` (no session header) opens a new session; its id is returned in `mcp-session-id`.
 * - Requests carrying a known session id are routed to that session.
 * - Any other POST (no session header, or an id unknown because the server restarted) is
 *   served by a throwaway stateless transport, so plain curl calls and clients holding
 *   stale ids keep working instead of failing with session errors.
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

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessionId = headerValue(req, 'mcp-session-id');
    const session = sessionId ? this.sessions.get(sessionId) : undefined;

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!session) return sendRpcError(res, 404, -32001, 'Session not found. Send initialize to start a new session.');
      session.lastSeen = Date.now();
      return session.transport.handleRequest(req, res);
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
      return sendRpcError(res, 405, -32000, 'Method not allowed.');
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
      return this.startSession(req, res, body);
    }
    return this.handleStateless(req, res, body);
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map((s) => s.server.close()));
  }

  private async startSession(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    if (this.sessions.size >= MAX_SESSIONS) this.evictOldest();
    const server = this.opts.createServer();
    this.trackClient(server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      ...this.rebindingOptions(),
      onsessioninitialized: (id) => {
        this.sessions.set(id, { transport, server, lastSeen: Date.now() });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) this.sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  private async handleStateless(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    const server = this.opts.createServer();
    this.trackClient(server);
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

  /** Reports the client name after initialize (stateless calls with initialize count too). */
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
    for (const [id, s] of this.sessions) {
      if (s.lastSeen < cutoff) {
        this.sessions.delete(id);
        void s.server.close();
      }
    }
  }

  private evictOldest(): void {
    let oldest: [string, Session] | undefined;
    for (const entry of this.sessions) {
      if (!oldest || entry[1].lastSeen < oldest[1].lastSeen) oldest = entry;
    }
    if (oldest) {
      this.sessions.delete(oldest[0]);
      void oldest[1].server.close();
    }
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
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}
