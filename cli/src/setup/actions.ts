import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Conflict, Drift } from './types.js';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
export function absolute(path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) throw new Conflict('需要绝对路径');
  const full = resolve(path);
  // Darwin exposes /tmp and /var through OS-owned aliases. Do not follow
  // arbitrary links (including a linked config directory or setup root).
  return process.platform === 'darwin' ? full.replace(/^\/(tmp|var)(?=\/|$)/, '/private/$1') : full;
}
export function stat(path: string) {
  return fs.lstatSync(path, { throwIfNoEntry: false });
}
export const uid = process.getuid?.();
const unsafe = (): never => {
  throw new Conflict('路径位于项目内、含链接或文件属主/权限异常');
};

// Only the caller's repository is protected. A git-managed HOME (or its
// ancestor) is a user configuration location, not a business workspace.
export function workspaceGuard(home: string) {
  const cwd = fs.realpathSync('.');
  let repo: string | undefined;
  for (let dir = cwd; dirname(dir) !== dir; dir = dirname(dir)) {
    if (!stat(join(dir, '.git'))) continue; // Directory or linked worktree marker.
    if (!inside(dir, home)) repo = dir;
    break;
  }
  const projectFiles = new Set([
    join(cwd, '.mcp.json'),
    join(cwd, '.cursor/mcp.json'),
    join(cwd, '.codex/config.toml'),
    join(cwd, '.codex/hooks.json'),
    join(cwd, '.claude/settings.json'),
    join(cwd, '.gemini/config/hooks.json'),
    join(cwd, '.claude.json'),
    join(cwd, '.gemini/config/mcp_config.json'),
  ]);
  return (path: string) => {
    if (repo && inside(repo, path)) unsafe();
    if (cwd !== home && projectFiles.has(path)) unsafe();
  };
}

// Check each component before descending or creating the next directory.
export function guard(path: string, create = false) {
  if (path !== absolute(path) || dirname(path) === path) unsafe();
  const parts: string[] = [];
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) parts.unshift(dir);
  for (const dir of parts) {
    let info = stat(dir);
    if (!info) {
      if (!create) return;
      fs.mkdirSync(dir, { mode: 0o700 });
      info = stat(dir);
    }
    if (!info?.isDirectory() || (uid !== undefined && info.uid !== uid && info.uid !== 0)) unsafe();
    if (uid !== undefined && info!.mode & 0o022 && !(info!.mode & 0o1000)) unsafe();
  }
  const file = stat(path);
  if (file && (!file.isFile() || file.nlink !== 1 || (uid !== undefined && file.uid !== uid))) unsafe();
}

export interface Snapshot {
  text: string;
  hash: string | null;
  version: string;
  mode: number;
}
export function read(path: string): Snapshot {
  guard(path);
  if (!stat(path)) return { text: '', hash: null, version: 'missing', mode: 0o600 };
  const fd = fs.openSync(
    path,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | fs.constants.O_NONBLOCK,
  );
  try {
    const meta = fs.fstatSync(fd, { bigint: true });
    if (
      !meta.isFile() ||
      meta.nlink !== 1n ||
      (uid !== undefined && Number(meta.uid) !== uid) ||
      meta.size > 16_777_216n
    )
      unsafe();
    const bytes = fs.readFileSync(fd);
    const text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const hash = digest(text);
    return {
      text,
      hash,
      version: [meta.dev, meta.ino, meta.mtimeNs, meta.ctimeNs, meta.size, hash].join(':'),
      mode: Number(meta.mode) & 0o777,
    };
  } finally {
    fs.closeSync(fd);
  }
}
// A native client may create a file using the process umask. Tighten it only
// after checking the file identity and expected contents through the same fd.
export function restoreMode(path: string, now: Snapshot, mode: number) {
  if (process.platform === 'win32' || now.mode === mode) return;
  guard(path);
  const fd = fs.openSync(
    path,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | fs.constants.O_NONBLOCK,
  );
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || !now.version.startsWith(`${info.dev}:${info.ino}:`))
      throw new Drift();
    unchanged(path, now);
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function unchanged(path: string, before: Snapshot) {
  if (read(path).version !== before.version) throw new Drift();
}
function syncDir(dir: string) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dir, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// No rename-over-existing for a new destination. For existing files the
// adjacent check narrows, but cannot eliminate, a non-cooperating writer race.
export function atomic(
  path: string,
  before: Snapshot,
  text: string | null,
  mode = before.mode,
  committed?: () => void,
) {
  guard(path, true);
  const dir = dirname(path);
  if (text === null) {
    unchanged(path, before);
    fs.unlinkSync(path);
  } else {
    const tmp = join(dir, `.glasspipe-${randomUUID()}.tmp`);
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, text, 'utf8');
        fs.fchmodSync(fd, mode);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      unchanged(path, before);
      if (before.hash === null) fs.linkSync(tmp, path);
      else fs.renameSync(tmp, path);
      committed?.();
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  }
  syncDir(dir);
  if (read(path).hash !== (text === null ? null : digest(text))) throw new Drift();
}

export async function locked<T>(root: string, work: () => Promise<T>): Promise<T> {
  const path = join(root, 'setup.lock');
  guard(path, true);
  let fd: number;
  try {
    fd = fs.openSync(path, 'wx', 0o600);
  } catch {
    throw new Conflict('setup.lock 已占用或不可写，请检查其他安装进程');
  }
  const own = fs.fstatSync(fd);
  try {
    return await work();
  } finally {
    fs.closeSync(fd);
    const current = stat(path);
    if (current?.ino === own.ino && current.dev === own.dev) fs.unlinkSync(path);
  }
}
