import { open, readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';

/**
 * Read-only file and directory access for the in-app code locator (docs/CONTRACT.md §1).
 *
 * Every request is resolved against the realpath of project_dir. Requests are rejected
 * when the path is absolute, contains "..", passes through .git / node_modules, names a
 * secret file, or resolves (through symlinks) outside the project.
 */

const MAX_LINES = 400;
const MAX_BYTES = 200 * 1024;
/** Bytes inspected for NUL / invalid UTF-8 to decide whether a file is binary. */
const SNIFF_BYTES = 8 * 1024;
const MAX_ENTRIES = 2_000;

export class FileAccessError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 415,
    message: string,
  ) {
    super(message);
  }
}

export interface DirectoryEntry {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size?: number;
}

export type FileResponse =
  | { kind: 'directory'; path: string; abs_path: string; entries: DirectoryEntry[] }
  | {
      kind: 'file';
      path: string;
      abs_path: string;
      language: string;
      line_count: number;
      truncated: boolean;
      content: string;
    };

const BLOCKED_DIRS = new Set(['.git', 'node_modules']);
const SECRET_NAMES = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.pgpass',
  '.htpasswd',
  'credentials.json',
  'credentials',
  'service-account.json',
]);
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks']);

/** True for names that must never be listed or read. Exported for tests. */
export function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (BLOCKED_DIRS.has(lower)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (SECRET_NAMES.has(lower)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(lower) && !lower.endsWith('.pub')) return true;
  return SECRET_EXTENSIONS.has(path.extname(lower));
}

const LANGUAGES: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.jsonc': 'json',
  '.jsonl': 'json',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.html': 'html',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.py': 'python',
  '.rb': 'ruby',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.swift': 'swift',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.sql': 'sql',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.xml': 'xml',
  '.svg': 'xml',
  '.graphql': 'graphql',
  '.proto': 'protobuf',
  '.lua': 'lua',
  '.txt': 'text',
};
const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  '.gitignore': 'text',
  '.dockerignore': 'text',
};

function languageFor(name: string): string {
  const lower = name.toLowerCase();
  return LANGUAGE_BY_NAME[lower] ?? LANGUAGES[path.extname(lower)] ?? 'text';
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);
}

/** Validates the requested path and returns its repo-relative segments. */
function segments(requested: string): string[] {
  if (requested.includes('\0')) throw new FileAccessError(400, 'Invalid path');
  const normalized = requested.replace(/\\/g, '/');
  if (path.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('~')) {
    throw new FileAccessError(403, 'Absolute paths are not allowed; pass a path relative to the project root');
  }
  const parts = normalized.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new FileAccessError(403, 'Path traversal ("..") is not allowed');
  const blocked = parts.find((p) => isSensitiveName(p));
  if (blocked) throw new FileAccessError(403, `Access to "${blocked}" is blocked`);
  return parts;
}

async function readHead(file: string, length: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** NUL bytes, or bytes that are not valid UTF-8, mean binary. */
function looksBinary(buf: Buffer): boolean {
  if (buf.includes(0)) return true;
  // A multi-byte character may be cut at the sniff boundary; ignore up to 3 trailing bytes.
  for (let cut = 0; cut <= Math.min(3, buf.length); cut++) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, buf.length - cut));
      return false;
    } catch {
      // try a shorter prefix
    }
  }
  return true;
}

export class ProjectFiles {
  private rootReal: Promise<string>;

  constructor(readonly projectDir: string) {
    this.rootReal = realpath(projectDir);
  }

  async read(requested: string): Promise<FileResponse> {
    let root: string;
    try {
      root = await this.rootReal;
    } catch {
      this.rootReal = realpath(this.projectDir); // the directory may appear later
      throw new FileAccessError(404, 'Project directory is not available');
    }
    const parts = segments(requested);
    const rel = parts.join('/');
    const target = path.join(root, ...parts);

    let real: string;
    try {
      real = await realpath(target);
    } catch {
      throw new FileAccessError(404, `Not found: ${rel || '.'}`);
    }
    if (!isInside(real, root)) throw new FileAccessError(403, 'Path resolves outside the project');
    // A symlink inside the project may still point at a blocked name (e.g. link -> .env).
    const realParts = path.relative(root, real).split(path.sep).filter(Boolean);
    const blocked = realParts.find((p) => isSensitiveName(p));
    if (blocked) throw new FileAccessError(403, `Access to "${blocked}" is blocked`);

    const st = await stat(real);
    if (st.isDirectory()) {
      return { kind: 'directory', path: rel, abs_path: target, entries: await this.list(real, rel, root) };
    }
    if (!st.isFile()) throw new FileAccessError(415, 'Not a regular file');
    return this.readFile(real, target, rel, st.size);
  }

  /** True when a symlink resolves inside the project to a name that is not blocked. */
  private async linkAllowed(full: string, root: string): Promise<boolean> {
    try {
      const real = await realpath(full);
      if (!isInside(real, root)) return false;
      return !path.relative(root, real).split(path.sep).some((p) => isSensitiveName(p));
    } catch {
      return false;
    }
  }

  private async list(dir: string, rel: string, root: string): Promise<DirectoryEntry[]> {
    const dirents = await readdir(dir, { withFileTypes: true });
    const entries = await Promise.all(
      dirents
        .filter((d) => !isSensitiveName(d.name))
        .map(async (d: Dirent): Promise<DirectoryEntry | null> => {
          const childRel = rel ? `${rel}/${d.name}` : d.name;
          let isDir = d.isDirectory();
          let size: number | undefined;
          // Only list what read() would serve: drop links that escape or hit a blocked name.
          if (d.isSymbolicLink() && !(await this.linkAllowed(path.join(dir, d.name), root))) return null;
          if (d.isSymbolicLink() || d.isFile()) {
            try {
              const st = await stat(path.join(dir, d.name));
              isDir = st.isDirectory();
              if (st.isFile()) size = st.size;
              else if (!isDir) return null;
            } catch {
              return null; // dangling link
            }
          } else if (!isDir) {
            return null; // sockets, fifos, devices
          }
          return { name: d.name, path: childRel, kind: isDir ? 'directory' : 'file', ...(size !== undefined ? { size } : {}) };
        }),
    );
    return entries
      .filter((e): e is DirectoryEntry => e !== null)
      .sort((a, b) => (a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) : a.name.localeCompare(b.name)))
      .slice(0, MAX_ENTRIES);
  }

  private async readFile(real: string, abs: string, rel: string, size: number): Promise<FileResponse> {
    const head = await readHead(real, Math.min(size, MAX_BYTES));
    if (looksBinary(head.subarray(0, SNIFF_BYTES))) throw new FileAccessError(415, 'Binary file cannot be previewed');

    let text = head.toString('utf8');
    let truncated = size > MAX_BYTES;
    if (truncated) text = text.replace(/�+$/, ''); // drop a character cut at the byte limit
    const lines = text.split('\n');
    if (text.endsWith('\n')) lines.pop();
    if (lines.length > MAX_LINES) {
      lines.length = MAX_LINES;
      truncated = true;
    }
    return {
      kind: 'file',
      path: rel,
      abs_path: abs,
      language: languageFor(path.basename(rel)),
      line_count: lines.length,
      truncated,
      content: lines.join('\n') + (truncated || !text.endsWith('\n') ? '' : '\n'),
    };
  }
}
