import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { ServerMode } from './projects.js';

/**
 * Local trust boundary of the HTTP surface (docs/CONTRACT.md §7.1.2, §7.5).
 *
 * Daemon mode:
 * - binds loopback only (127.0.0.1 / localhost / ::1; wildcard hosts are refused);
 * - every request (HTTP, OPTIONS, static, /mcp, WS upgrade) must carry a Host naming a
 *   loopback alias with the actually bound port; X-Forwarded-* headers are ignored;
 * - a browser Origin must be exactly the same origin or an explicit dev origin; `null`
 *   origins and cross-site Fetch Metadata are refused; CORS headers are only sent for an
 *   allowlisted dev origin, echoing it with `Vary: Origin` (never `*`);
 * - requests without Origin (CLI, curl, MCP stdio proxy) are trusted on loopback;
 * - a write that carries a body must be `application/json` (no cross-site form posts).
 *
 * Legacy mode keeps the old permissive behavior (`Access-Control-Allow-Origin: *`) so the old
 * startup path and its tests are unchanged.
 */

export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'] as const;
const ALLOW_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
const ALLOW_HEADERS = 'Content-Type, mcp-session-id, Accept, mcp-protocol-version, Last-Event-ID';
const EXPOSE_HEADERS = 'mcp-session-id, mcp-protocol-version';

const LEGACY_CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': ALLOW_METHODS,
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Expose-Headers': EXPOSE_HEADERS,
  'Access-Control-Max-Age': '86400',
};

export interface PolicyDecision {
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
  /** Allowlisted cross-origin dev origin to echo in CORS headers. */
  corsOrigin?: string;
}

/** Throws unless `host` is a loopback address the daemon may bind. */
export function assertLoopbackBind(host: string): void {
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) {
    throw new Error(`Refusing to bind the daemon to "${host}": only 127.0.0.1, localhost or ::1 are allowed`);
  }
}

/** Parses GLASSPIPE_DEV_ORIGINS ("http://localhost:5173,http://127.0.0.1:5173"). */
export function parseDevOrigins(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? '').split(',')) {
    const v = part.trim();
    if (!v) continue;
    try {
      const u = new URL(v);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v.replace(/\/+$/, '')) out.push(u.origin);
    } catch {
      // ignored: not an origin
    }
  }
  return [...new Set(out)];
}

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export class HttpPolicy {
  private port = 0;
  private readonly devOrigins: Set<string>;

  constructor(
    readonly mode: ServerMode,
    devOrigins: string[] = [],
  ) {
    this.devOrigins = new Set(devOrigins);
  }

  setPort(port: number): void {
    this.port = port;
  }

  /** Host header values accepted for the bound port. */
  allowedHosts(): string[] {
    return ['127.0.0.1', 'localhost', '[::1]'].map((h) => `${h}:${this.port}`);
  }

  /** Exact same-origin values for the bound port. */
  sameOrigins(): string[] {
    return this.allowedHosts().map((h) => `http://${h}`);
  }

  /**
   * Host / Origin / Fetch-Metadata check. Runs before any body is read, for every kind of
   * request including WebSocket upgrades.
   */
  check(req: IncomingMessage): PolicyDecision {
    if (this.mode === 'legacy') return { ok: true };
    const host = header(req.headers, 'host')?.trim().toLowerCase();
    if (!host || !this.allowedHosts().includes(host)) {
      return { ok: false, status: 403, code: 'ACCESS_DENIED', error: 'Host not allowed: Glasspipe only answers on its loopback address and port' };
    }
    // One order for every request (docs/CONTRACT.md §7.1.2): cross-site Fetch Metadata first,
    // then opaque origins, then the exact allowlist (same origin, explicit dev origins).
    // Requests without Origin (CLI, curl, MCP stdio proxy) are trusted on loopback.
    const origin = header(req.headers, 'origin');
    const site = header(req.headers, 'sec-fetch-site')?.trim().toLowerCase();
    if (site === 'cross-site') return { ok: false, status: 403, code: 'ACCESS_DENIED', error: 'Cross-site requests are not allowed' };
    if (origin === undefined) return { ok: true };
    const o = origin.trim();
    if (o === 'null' || !o) return { ok: false, status: 403, code: 'ACCESS_DENIED', error: 'Opaque (null) origins are not allowed' };
    if (this.sameOrigins().includes(o)) return { ok: true };
    if (this.devOrigins.has(o)) return { ok: true, corsOrigin: o };
    return { ok: false, status: 403, code: 'ACCESS_DENIED', error: 'Origin not allowed' };
  }

  /** CORS headers for a decision (legacy: wildcard; daemon: only an allowlisted dev origin). */
  applyCors(res: ServerResponse, decision: PolicyDecision): void {
    if (this.mode === 'legacy') {
      for (const [k, v] of Object.entries(LEGACY_CORS)) res.setHeader(k, v);
      return;
    }
    res.setHeader('Vary', 'Origin');
    if (!decision.corsOrigin) return;
    res.setHeader('Access-Control-Allow-Origin', decision.corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', ALLOW_METHODS);
    res.setHeader('Access-Control-Allow-Headers', ALLOW_HEADERS);
    res.setHeader('Access-Control-Expose-Headers', EXPOSE_HEADERS);
    res.setHeader('Access-Control-Max-Age', '600');
  }

  /**
   * Daemon: a mutation with a body must declare JSON. Writes without a body (DELETE, a
   * POST such as rescan with no payload) are allowed. Returns an error decision or null.
   */
  checkBodyType(req: IncomingMessage): PolicyDecision | null {
    if (this.mode === 'legacy') return null;
    const m = req.method ?? 'GET';
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null;
    const length = header(req.headers, 'content-length');
    const chunked = header(req.headers, 'transfer-encoding');
    const hasBody = (length !== undefined && length.trim() !== '0') || chunked !== undefined;
    if (!hasBody) return null;
    const type = header(req.headers, 'content-type')?.split(';')[0].trim().toLowerCase();
    if (type === 'application/json') return null;
    return { ok: false, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Request body must be application/json' };
  }
}

/** Unified error body: { error, code, project_id?, retryable? } (docs/CONTRACT.md §7.2.2). */
export function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  error: string,
  extra: { project_id?: string; retryable?: boolean; headers?: Record<string, string> } = {},
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const retryable = extra.retryable ?? (status === 503 ? true : undefined);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(extra.headers ?? {}) });
  res.end(
    JSON.stringify({
      error,
      code,
      ...(extra.project_id ? { project_id: extra.project_id } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
    }),
  );
}

/** Security headers sent on every daemon response. */
export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}
