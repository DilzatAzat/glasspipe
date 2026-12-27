import { closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync, chmodSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import path from 'node:path';

/**
 * Daemon lifecycle files under the state root (docs/CONTRACT.md §7.1.4):
 *
 * - `<stateRoot>/` (0700) — created when missing; an existing root owned by someone else or
 *   reachable through a symlink is refused.
 * - `daemon.lock` — lifecycle lock, exclusive create; holds `{ pid, instance_id }`. A lock
 *   whose pid is gone and whose control socket does not answer is stale and is replaced;
 *   anything else means another daemon owns this root.
 * - `daemon.json` (0600) — discovery record written atomically once ready; removed on exit
 *   only when it still names this instance.
 * - `control.sock` (0600) — newline-delimited JSON control channel: `status`, `drain`,
 *   `stop` (the last two require `expected_instance_id`).
 *
 * No lock is a substitute for these checks on Windows (named pipes are not implemented here).
 */

export interface DaemonInfo {
  pid: number;
  host: string;
  port: number;
  version: string;
  protocol: number;
  state_schema: number;
  instance_id: string;
  started_at: string;
}

export type DaemonState = 'starting' | 'ready' | 'draining';

export interface ControlHandlers {
  status: () => Record<string, unknown>;
  /** Starts a graceful drain + exit; resolves once the drain has been scheduled. */
  drain: (kind: 'drain' | 'stop') => void;
}

export class DaemonLockError extends Error {
  constructor(
    message: string,
    readonly code: 'LOCKED' | 'UNSAFE_STATE_ROOT' | 'SOCKET_PATH_TOO_LONG',
  ) {
    super(message);
  }
}

const MAX_LINE = 64 * 1024;
/** sun_path is 104 bytes on macOS, 108 on Linux (including the terminating NUL). */
const MAX_SOCKET_PATH = process.platform === 'darwin' ? 103 : 107;

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Writes `data` to `file` via a temp file + fsync + rename, mode 0600. */
function writeFileAtomicPrivate(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

/** Sends one control command to a socket; resolves the parsed reply or null when nobody answers. */
export function controlRequest(socketPath: string, message: object, timeoutMs = 2000): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let done = false;
    let buf = '';
    const finish = (v: Record<string, unknown> | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const sock = createConnection(socketPath);
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('connect', () => sock.write(`${JSON.stringify(message)}\n`));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        finish(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
      } catch {
        finish(null);
      }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

export class DaemonFiles {
  readonly lockPath: string;
  readonly metaPath: string;
  readonly socketPath: string;
  private lockHeld = false;
  private control: Server | null = null;

  constructor(
    readonly stateRoot: string,
    readonly instanceId: string,
  ) {
    this.lockPath = path.join(stateRoot, 'daemon.lock');
    this.metaPath = path.join(stateRoot, 'daemon.json');
    this.socketPath = path.join(stateRoot, 'control.sock');
  }

  /** Creates the state root with 0700, or checks an existing one is a private directory of this user. */
  prepareRoot(): void {
    if (!existsSync(this.stateRoot)) {
      mkdirSync(this.stateRoot, { recursive: true, mode: 0o700 });
    }
    const st = lstatSync(this.stateRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new DaemonLockError(`State root ${this.stateRoot} must be a real directory`, 'UNSAFE_STATE_ROOT');
    }
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new DaemonLockError(`State root ${this.stateRoot} is owned by another user`, 'UNSAFE_STATE_ROOT');
    }
    if ((st.mode & 0o077) !== 0) chmodSync(this.stateRoot, 0o700);
    if (Buffer.byteLength(this.socketPath) > MAX_SOCKET_PATH) {
      throw new DaemonLockError(`Control socket path is too long: ${this.socketPath}`, 'SOCKET_PATH_TOO_LONG');
    }
  }

  /**
   * Takes the lifecycle lock. A leftover lock is replaced only when its process is gone and
   * no control socket answers; a live or unverifiable owner is reported, never killed.
   */
  async acquireLock(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        try {
          writeSync(fd, JSON.stringify({ pid: process.pid, instance_id: this.instanceId, locked_at: new Date().toISOString() }));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        this.lockHeld = true;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      let owner: { pid?: unknown } = {};
      try {
        owner = JSON.parse(readFileSync(this.lockPath, 'utf8')) as { pid?: unknown };
      } catch {
        owner = {};
      }
      const pid = typeof owner.pid === 'number' ? owner.pid : NaN;
      const answering = existsSync(this.socketPath) ? (await controlRequest(this.socketPath, { cmd: 'status' }, 800)) !== null : false;
      if (pidAlive(pid) || answering) {
        throw new DaemonLockError(`Another Glasspipe daemon (pid ${Number.isNaN(pid) ? 'unknown' : pid}) owns ${this.stateRoot}`, 'LOCKED');
      }
      // Stale: owner gone, nobody on the control socket.
      for (const f of [this.lockPath, this.socketPath]) {
        try {
          unlinkSync(f);
        } catch {
          // already gone
        }
      }
    }
    throw new DaemonLockError(`Could not take ${this.lockPath}`, 'LOCKED');
  }

  writeMeta(info: DaemonInfo): void {
    writeFileAtomicPrivate(this.metaPath, `${JSON.stringify(info, null, 2)}\n`);
  }

  readMeta(): Partial<DaemonInfo> | null {
    try {
      return JSON.parse(readFileSync(this.metaPath, 'utf8')) as Partial<DaemonInfo>;
    } catch {
      return null;
    }
  }

  /** Binds control.sock (0600) and serves status / drain / stop. */
  async startControl(handlers: ControlHandlers): Promise<void> {
    if (existsSync(this.socketPath)) {
      // Only reachable with the lock held: a leftover socket file of a dead daemon.
      unlinkSync(this.socketPath);
    }
    const server = createServer((sock) => this.onControl(sock, handlers));
    const oldMask = process.umask(0o177);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.socketPath, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } finally {
      process.umask(oldMask);
    }
    chmodSync(this.socketPath, 0o600);
    this.control = server;
  }

  private onControl(sock: Socket, handlers: ControlHandlers): void {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', () => undefined);
    const reply = (msg: object) => {
      if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
    };
    sock.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX_LINE) {
        reply({ ok: false, code: 'INVALID_INPUT', error: 'Command too long' });
        sock.destroy();
        return;
      }
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: { cmd?: unknown; expected_instance_id?: unknown };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          reply({ ok: false, code: 'INVALID_INPUT', error: 'Commands are one JSON object per line' });
          continue;
        }
        if (msg.cmd === 'status') {
          reply({ ok: true, ...handlers.status() });
        } else if (msg.cmd === 'drain' || msg.cmd === 'stop') {
          if (msg.expected_instance_id !== this.instanceId) {
            reply({ ok: false, code: 'INSTANCE_MISMATCH', error: 'expected_instance_id does not match this daemon', instance_id: this.instanceId });
            continue;
          }
          reply({ ok: true, state: 'draining', instance_id: this.instanceId });
          handlers.drain(msg.cmd);
        } else {
          reply({ ok: false, code: 'INVALID_INPUT', error: 'Unknown command; use status, drain or stop' });
        }
      }
    });
  }

  async stopControl(): Promise<void> {
    const server = this.control;
    this.control = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /**
   * Removes daemon.json (only while it still names this instance), control.sock and the lock.
   * Safe to call more than once.
   */
  cleanup(): void {
    const meta = this.readMeta();
    if (meta?.instance_id === this.instanceId) {
      try {
        unlinkSync(this.metaPath);
      } catch {
        // gone
      }
    }
    try {
      if (existsSync(this.socketPath) && statSync(this.socketPath).isSocket()) unlinkSync(this.socketPath);
    } catch {
      // gone
    }
    if (this.lockHeld) {
      try {
        const owner = JSON.parse(readFileSync(this.lockPath, 'utf8')) as { instance_id?: unknown };
        if (owner.instance_id === this.instanceId) unlinkSync(this.lockPath);
      } catch {
        // gone or unreadable
      }
      this.lockHeld = false;
    }
  }
}
