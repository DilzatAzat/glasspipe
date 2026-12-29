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
  stderr?: string;
  /** Output went over `maxBytes`; stdout holds the first `maxBytes` bytes. */
  truncated: boolean;
  /** The process could not be started at all (command missing, bad cwd). */
  failed: boolean;
}

export interface ProcOptions {
  cwd?: string;
  timeoutMs?: number;
  /** On POSIX, stop hooks and transports together with their parent at the deadline. */
  killGroup?: boolean;
  maxBytes?: number;
  /** Extra environment variables. */
  env?: Record<string, string | undefined>;
  /** Running children are added here so a caller can kill them on shutdown. */
  children?: Set<ChildProcess>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** GIT_OPTIONAL_LOCKS=0 keeps `git status` from taking index.lock, so polling never collides with an agent's own git commands. */
const BASE_ENV = { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };

export function runProcess(cmd: string, args: string[], opts: ProcOptions = {}): Promise<ProcResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const isolated = opts.killGroup === true && process.platform !== 'win32';
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        detached: isolated,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...BASE_ENV, ...opts.env },
      });
    } catch {
      resolve({ code: null, stdout: '', truncated: false, failed: true });
      return;
    }
    opts.children?.add(child);
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let errorSize = 0;
    // Drain both streams independently. Never kill a successful mutation for a verbose warning.
    child.stderr!.on('data', (chunk: Buffer) => {
      if (errorSize >= maxBytes) return;
      errors.push(chunk.subarray(0, maxBytes - errorSize));
      errorSize += chunk.length;
    });
    let size = 0;
    let truncated = false;
    const terminate = () => {
      if (isolated && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
          return;
        } catch { /* The process group may already have exited. */ }
      }
      child.kill('SIGKILL');
    };
    const timer = setTimeout(terminate, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (truncated) return;
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
        terminate();
        return;
      }
      chunks.push(chunk);
    });
    const done = (r: Omit<ProcResult, 'truncated'>) => {
      clearTimeout(timer);
      opts.children?.delete(child);
      resolve({ ...r, truncated, stderr: Buffer.concat(errors).toString('utf8') });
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
 * Paths from `git status --porcelain -z`. Each record is `XY<space>path`; when either status
 * column is R (renamed) or C (copied) the next NUL field is the original path, which is
 * skipped (` R new\0old\0` for a rename in the working tree, `R  new\0old\0` when staged).
 * Only complete records count: the text after the last NUL is dropped (output cut at
 * `maxBytes`). Paths are relative to the repository top, whatever directory git ran in.
 */
export function parseStatusZ(out: string): string[] {
  const files: string[] = [];
  const parts = out.split('\0');
  parts.pop(); // "" after the final NUL, or an incomplete record
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4 || entry[2] !== ' ') continue;
    files.push(entry.slice(3));
    if ('RC'.includes(entry[0]) || 'RC'.includes(entry[1])) i += 1; // skip the original path
  }
  return files;
}
