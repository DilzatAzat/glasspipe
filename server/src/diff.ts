import { spawn } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { FileAccessError, isInside, looksBinary, segments } from './files.js';
import type { FileDiffResponse } from './types.js';

/**
 * GET /api/diff (docs/CONTRACT.md §2.2): unified diff of one project file, working tree
 * against `base` (a hex commit) or HEAD. Paths go through the same rules as /api/file;
 * git runs with an argument vector (no shell), `--` before the path, and no external diff
 * tools or text conversion filters.
 */

export const MAX_DIFF_LINES = 300;
export const MAX_DIFF_BYTES = 120 * 1024;
const GIT_TIMEOUT_MS = 5_000;
const NEW_FILE_MAX_BYTES = 1024 * 1024;
const HEX = /^[0-9a-f]{4,64}$/i;

interface GitRun {
  code: number | null;
  stdout: string;
  overflow: boolean;
}

function git(cwd: string, args: string[], maxBytes = MAX_DIFF_BYTES * 2): Promise<GitRun> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', ['-C', cwd, '-c', 'core.quotePath=false', ...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat' },
      });
    } catch {
      resolve({ code: null, stdout: '', overflow: false });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), GIT_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => {
      if (overflow) return;
      size += c.length;
      if (size > maxBytes) {
        overflow = true;
        child.kill('SIGKILL');
      } else chunks.push(c);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: '', overflow });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), overflow });
    });
  });
}

function empty(rel: string): FileDiffResponse {
  return { path: rel, base_commit: null, has_changes: false, truncated: false, diff: '', stats: { additions: 0, deletions: 0 } };
}

/** Cuts to MAX_DIFF_LINES / MAX_DIFF_BYTES and counts +/- body lines (headers excluded). */
function finish(rel: string, base: string | null, raw: string, overflow: boolean): FileDiffResponse {
  const all = raw.replace(/\n$/, '').split('\n');
  let additions = 0;
  let deletions = 0;
  for (const l of all) {
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) additions += 1;
    else if (l.startsWith('-')) deletions += 1;
  }
  let lines = all.slice(0, MAX_DIFF_LINES);
  let truncated = overflow || all.length > MAX_DIFF_LINES;
  let text = lines.join('\n');
  if (Buffer.byteLength(text, 'utf8') > MAX_DIFF_BYTES) {
    truncated = true;
    while (lines.length > 0 && Buffer.byteLength(lines.join('\n'), 'utf8') > MAX_DIFF_BYTES) lines = lines.slice(0, -1);
    text = lines.join('\n');
  }
  return { path: rel, base_commit: base, has_changes: raw.trim().length > 0, truncated, diff: text, stats: { additions, deletions } };
}

export async function fileDiff(projectDir: string, requested: string, baseParam: string | null): Promise<FileDiffResponse> {
  const parts = segments(requested); // 400 / 403 for NUL, absolute, "..", secret names
  if (parts.length === 0) throw new FileAccessError(400, 'Pass a file path');
  const rel = parts.join('/');
  if (baseParam !== null && baseParam !== '' && !HEX.test(baseParam)) {
    throw new FileAccessError(400, '"base" must be a hex commit id');
  }

  let root: string;
  try {
    root = await realpath(projectDir);
  } catch {
    throw new FileAccessError(404, 'Project directory is not available');
  }
  // The file may be deleted in the working tree, so check the deepest existing ancestor
  // instead of the file itself, and the file when it exists. Both must stay inside root.
  const target = path.join(root, ...parts);
  let probe = target;
  for (;;) {
    try {
      await lstat(probe);
      break;
    } catch {
      const up = path.dirname(probe);
      if (up === probe) break;
      probe = up;
    }
  }
  const realProbe = await realpath(probe).catch(() => root);
  if (!isInside(realProbe, root)) throw new FileAccessError(403, 'Path resolves outside the project');
  // segments() already rejected secret names in the requested path; re-check the real path
  // so a symlink cannot alias one (e.g. notes.txt -> .env).
  try {
    segments(path.relative(root, realProbe).split(path.sep).join('/'));
  } catch {
    throw new FileAccessError(403, 'Path is blocked');
  }
  const exists = probe === target;
  if (exists && (await lstat(target)).isDirectory()) throw new FileAccessError(400, 'Path is a directory; pass a file');

  const top = await git(root, ['rev-parse', '--show-toplevel'], 64 * 1024);
  if (top.code !== 0) return empty(rel);

  let base: string | null = null;
  if (baseParam) {
    const v = await git(root, ['rev-parse', '--verify', '--quiet', `${baseParam}^{commit}`], 4096);
    if (v.code !== 0) throw new FileAccessError(404, `Unknown commit: ${baseParam}`);
    base = v.stdout.trim();
  } else {
    const h = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], 4096);
    base = h.code === 0 ? h.stdout.trim() : null;
  }

  // Untracked files: git diff shows nothing, so render them as all-added.
  const tracked = await git(root, ['ls-files', '--error-unmatch', '--', rel], 64 * 1024);
  if (tracked.code !== 0) {
    if (base) {
      // Deleted or renamed since base: let git show the deletion if it knew the file then.
      const inBase = await git(root, ['cat-file', '-e', `${base}:${rel}`], 4096);
      if (inBase.code === 0) return runDiff(root, rel, base);
    }
    if (!exists) return { ...empty(rel), base_commit: base };
    return untrackedPreview(target, rel, base);
  }
  if (!base) return untrackedPreview(target, rel, null); // tracked but no commit yet (fresh repo)
  return runDiff(root, rel, base);
}

async function runDiff(root: string, rel: string, base: string): Promise<FileDiffResponse> {
  const res = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', base, '--', rel]);
  // A failure is not "no changes": the reviewer must see that the diff could not be read.
  if (res.code !== 0 && !res.overflow) throw new FileAccessError(500, 'Failed to compute git diff');
  return finish(rel, base, res.stdout, res.overflow);
}

function placeholder(rel: string, base: string | null, why: string): FileDiffResponse {
  return { path: rel, base_commit: base, has_changes: true, truncated: true, diff: `新文件（${why}），不显示内容`, stats: { additions: 0, deletions: 0 } };
}

async function untrackedPreview(target: string, rel: string, base: string | null): Promise<FileDiffResponse> {
  let size: number;
  try {
    const st = await lstat(target);
    if (!st.isFile()) return placeholder(rel, base, '不是普通文件');
    size = st.size;
  } catch {
    throw new FileAccessError(500, 'Failed to read the new file');
  }
  // Check the size before reading, so a huge untracked file is never loaded into memory.
  if (size > NEW_FILE_MAX_BYTES) return placeholder(rel, base, '过大');
  let buf: Buffer;
  try {
    buf = await readFile(target);
  } catch {
    throw new FileAccessError(500, 'Failed to read the new file');
  }
  if (looksBinary(buf.subarray(0, 8192))) return placeholder(rel, base, '二进制');
  const body = buf.toString('utf8').replace(/\n$/, '');
  const lines = body === '' ? [] : body.split(/\r?\n/);
  const header = [`--- /dev/null`, `+++ b/${rel}`, `@@ -0,0 +1,${lines.length} @@`];
  return finish(rel, base, [...header, ...lines.map((l) => `+${l}`)].join('\n'), false);
}
