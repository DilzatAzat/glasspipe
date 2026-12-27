import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isInside } from './paths.js';

/**
 * Serves the built web app from `webRoot` (docs/CONTRACT.md §7.1.3).
 *
 * Only files on an allowlist are served: the release manifest (`glasspipe-manifest.json`,
 * `{ files: [{ path, sha256? }] }`) when present, else every regular file found by a
 * bounded walk of webRoot at startup. Paths are resolved strictly: malformed encoding,
 * `..`, NUL, backslashes, dotfiles, source maps and symlinks leaving webRoot are refused.
 * Only `/` and `/index.html` return HTML; there is no SPA fallback. Directories are never
 * listed.
 */

const MANIFEST = 'glasspipe-manifest.json';
const MAX_FILES = 5_000;
const MAX_DEPTH = 8;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
};

/**
 * CSP for the app: scripts and connections only to this origin; inline styles are allowed
 * because React / XYFlow set layout through style attributes.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

interface Entry {
  rel: string;
  sha256?: string;
}

export type StaticResult = 'served' | 'not_found' | 'method_not_allowed';

export class StaticWeb {
  private readonly root: string | null;
  private readonly files = new Map<string, Entry>();

  constructor(webRoot: string | null | undefined) {
    let root: string | null = null;
    if (webRoot) {
      try {
        root = realpathSync(webRoot);
        if (!statSync(root).isDirectory()) root = null;
      } catch {
        root = null;
      }
    }
    this.root = root;
    if (root) this.loadAllowlist(root);
  }

  get enabled(): boolean {
    return this.root !== null && this.files.has('index.html');
  }

  get fileCount(): number {
    return this.files.size;
  }

  private loadAllowlist(root: string): void {
    const manifest = path.join(root, MANIFEST);
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { files?: Array<{ path?: unknown; sha256?: unknown }> };
        for (const f of parsed.files ?? []) {
          if (typeof f?.path !== 'string') continue;
          const rel = this.cleanRel(f.path);
          if (rel) this.files.set(rel, { rel, ...(typeof f.sha256 === 'string' ? { sha256: f.sha256 } : {}) });
        }
        return;
      } catch (err) {
        console.warn(`[web] ${MANIFEST} is invalid (${(err as Error).message}); falling back to a directory scan`);
        this.files.clear();
      }
    }
    this.walk(root, '', 0);
  }

  private walk(root: string, rel: string, depth: number): void {
    if (depth > MAX_DEPTH || this.files.size >= MAX_FILES) return;
    let names: string[];
    try {
      names = readdirSync(path.join(root, rel));
    } catch {
      return;
    }
    for (const name of names) {
      if (this.files.size >= MAX_FILES) return;
      if (name.startsWith('.') || name.endsWith('.map') || name === MANIFEST) continue;
      const childRel = rel ? `${rel}/${name}` : name;
      const abs = path.join(root, childRel);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) this.walk(root, childRel, depth + 1);
      else if (st.isFile() && this.cleanRel(childRel)) this.files.set(childRel, { rel: childRel });
    }
  }

  /** Normalized allowlist key, or null for anything that must never be served. */
  private cleanRel(raw: string): string | null {
    if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
    const parts = raw.replace(/^\/+/, '').split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'))) return null;
    const rel = parts.join('/');
    if (rel.endsWith('.map') || rel === MANIFEST) return null;
    return rel;
  }

  /**
   * Serves GET/HEAD for a static path. Returns what happened so the caller can send the
   * error (JSON for /api, plain 404 otherwise).
   */
  async handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<StaticResult> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return 'method_not_allowed';
    if (!this.root) return 'not_found';
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return 'not_found';
    }
    const rel = decoded === '/' ? 'index.html' : this.cleanRel(decoded);
    if (!rel) return 'not_found';
    // HTML is only ever the entry page: no wildcard SPA fallback, no other HTML files.
    if (rel.endsWith('.html') && rel !== 'index.html') return 'not_found';
    const entry = this.files.get(rel);
    if (!entry) return 'not_found';
    const abs = path.join(this.root, rel);
    let real: string;
    try {
      real = realpathSync(abs);
    } catch {
      return 'not_found';
    }
    if (!isInside(real, this.root)) return 'not_found'; // symlink escape
    let body: Buffer;
    try {
      if (!statSync(real).isFile()) return 'not_found';
      body = await readFile(real);
    } catch {
      return 'not_found';
    }
    if (entry.sha256 && createHash('sha256').update(body).digest('hex') !== entry.sha256) {
      console.warn(`[web] ${rel} does not match the release manifest; not served`);
      return 'not_found';
    }
    const ext = path.extname(rel).toLowerCase();
    const headers: Record<string, string | number> = {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': body.length,
    };
    if (rel === 'index.html') {
      headers['Cache-Control'] = 'no-cache';
      headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
    } else if (rel.startsWith('assets/')) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else {
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return 'served';
  }
}
