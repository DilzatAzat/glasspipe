import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Child processes for git and the process table (freshness, diff, watcher). Arguments are
 * passed as an array, never through a shell. Every run has a timeout and an output cap, and
 * resolves rather than rejects, so callers stay fail-soft.
 */

export interface ProcResult {
  /** null when the process could not start or was killed by a signal. */
  code: number | null;
  stdout: string;
  /** Output went over `maxBytes`; stdout holds the first `maxBytes` bytes. */
  truncated: boolean;
  /** The process could not be started at all (command missing, bad cwd). */
  failed: boolean;
}

export interface ProcOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** Running children are added here so a caller can kill them on shutdown. */
  children?: Set<ChildProcess>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** GIT_OPTIONAL_LOCKS=0 keeps `git status` from taking index.lock, so polling never collides with an agent's own git commands. */
const BASE_ENV = { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };

export function runProcess(cmd: string, args: string[], opts: ProcOptions = {}): Promise<ProcResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, ...BASE_ENV, ...opts.env },
      });
    } catch {
      resolve({ code: null, stdout: '', truncated: false, failed: true });
      return;
    }
    opts.children?.add(child);
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (truncated) return;
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    const done = (r: Omit<ProcResult, 'truncated'>) => {
      clearTimeout(timer);
      opts.children?.delete(child);
      resolve({ ...r, truncated });
    };
    child.on('error', () => done({ code: null, stdout: '', failed: true }));
    child.on('close', (code) => done({ code, stdout: Buffer.concat(chunks).toString('utf8'), failed: false }));
  });
}

/** `git -C <cwd> -c core.quotePath=false <args>`. */
export function git(cwd: string, args: string[], opts: Omit<ProcOptions, 'cwd'> = {}): Promise<ProcResult> {
  return runProcess('git', ['-C', cwd, '-c', 'core.quotePath=false', ...args], opts);
}

/**
 * Paths from `git status --porcelain -z`. Renames and copies contribute their new path.
 * Paths are relative to the repository top, whatever directory git ran in.
 */
export function parseStatusZ(out: string): string[] {
  const files: string[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    files.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i += 1; // skip the original path
  }
  return files;
}
