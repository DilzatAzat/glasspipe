import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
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
  /** Fixed, compact fields only (CLI reads at most 16 KB). */
  status: () => Record<string, unknown>;
  /** Optional diagnostics (per-project counts), bounded by the caller. */
  diag?: () => Record<string, unknown>;
  /** Starts a graceful drain + exit; resolves once the drain has been scheduled. */
  drain: (kind: 'drain' | 'stop') => void;
}

export class DaemonLockError extends Error {
  /** CLI exit code: 4 = another instance owns the state root / unsafe root (docs/CONTRACT.md §7.3). */
  readonly exitCode = 4;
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
  private socketIno: number | null = null;
  private readonly connections = new Set<Socket>();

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
   * Takes the lifecycle lock (docs/CONTRACT.md §7.1.4).
   *
   * The owner record is written completely to a private temp file and published with
   * link(2), which fails when the lock exists: no reader ever sees a partial owner. A
   * leftover lock is taken over only while holding `daemon.lock.takeover` (published the
   * same way), and only if, under that guard, the lock is still the same file (inode +
   * instance) whose pid is gone and whose control socket does not answer. A live, unreadable
   * or recently written owner is reported as LOCKED, never removed or killed.
   */
  async acquireLock(): Promise<void> {
    const record = JSON.stringify({ pid: process.pid, instance_id: this.instanceId, locked_at: new Date().toISOString() });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (publishExclusive(this.lockPath, record)) {
        this.lockHeld = true;
        return;
      }
      const seen = readOwner(this.lockPath);
      if (!seen) continue; // vanished between link and read: retry
      if (!(await this.isStale(seen))) {
        throw new DaemonLockError(`Another Glasspipe daemon (pid ${seen.pid ?? 'unknown'}) owns ${this.stateRoot}`, 'LOCKED');
      }
      const guard = `${this.lockPath}.takeover`;
      if (!publishExclusive(guard, record)) {
        const other = readOwner(guard);
        // A takeover guard whose owner died is itself stale; anything else: someone else is taking over.
        if (other && other.pid !== undefined && !pidAlive(other.pid) && Date.now() - other.mtimeMs > 5000) unlinkIfSame(guard, other);
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      try {
        const again = readOwner(this.lockPath);
        // Still the very lock we judged stale: remove it and its leftover socket.
        if (again && again.ino === seen.ino && again.instance_id === seen.instance_id) {
          unlinkIfSame(this.lockPath, again);
          try {
            if (lstatSync(this.socketPath).isSocket()) unlinkSync(this.socketPath);
          } catch {
            // no leftover socket
          }
        }
      } finally {
        const mine = readOwner(guard);
        if (mine?.instance_id === this.instanceId) unlinkIfSame(guard, mine);
      }
    }
    throw new DaemonLockError(`Could not take ${this.lockPath}`, 'LOCKED');
  }

  private async isStale(owner: OwnerRecord): Promise<boolean> {
    if (owner.pid !== undefined && pidAlive(owner.pid)) return false;
    if (existsSync(this.socketPath) && (await controlRequest(this.socketPath, { cmd: 'status' }, 800)) !== null) return false;
    // An unreadable owner (older format, damaged) is only stale once it is clearly old.
    if (owner.pid === undefined) return Date.now() - owner.mtimeMs > 30_000;
    return true;
  }

  get holdsLock(): boolean {
    if (!this.lockHeld) return false;
    return readOwner(this.lockPath)?.instance_id === this.instanceId;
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
    this.socketIno = lstatSync(this.socketPath).ino;
    this.control = server;
  }

  private onControl(sock: Socket, handlers: ControlHandlers): void {
    this.connections.add(sock);
    sock.once('close', () => this.connections.delete(sock));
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
        } else if (msg.cmd === 'diag') {
          reply({ ok: true, ...(handlers.diag?.() ?? {}) });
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

  /** Stops accepting control connections and ends open ones (bounded: 500 ms, then destroyed). */
  async stopControl(): Promise<void> {
    const server = this.control;
    this.control = null;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const c of this.connections) c.end();
    const force = setTimeout(() => {
      for (const c of this.connections) c.destroy();
    }, 500);
    force.unref();
    await closed;
    clearTimeout(force);
  }

  /**
   * Removes this instance's lifecycle files: daemon.json only while it names this instance,
   * control.sock only while it is the socket this instance bound, and the lock only while it
   * is this instance's record. Files of another (newer) instance are never touched.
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
    if (this.socketIno !== null && this.holdsLock) {
      try {
        const st = lstatSync(this.socketPath);
        if (st.isSocket() && st.ino === this.socketIno) unlinkSync(this.socketPath);
      } catch {
        // gone
      }
    }
    this.socketIno = null;
    if (this.lockHeld) {
      const owner = readOwner(this.lockPath);
      if (owner?.instance_id === this.instanceId) unlinkIfSame(this.lockPath, owner);
      this.lockHeld = false;
    }
  }
}

interface OwnerRecord {
  pid?: number;
  instance_id?: string;
  ino: number;
  mtimeMs: number;
}

/** Publishes `data` at `target` only if nothing is there: complete temp file + link(2). */
function publishExclusive(target: string, data: string): boolean {
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, target);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

function readOwner(file: string): OwnerRecord | null {
  let st;
  try {
    st = lstatSync(file);
  } catch {
    return null;
  }
  let parsed: { pid?: unknown; instance_id?: unknown } = {};
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof parsed;
  } catch {
    parsed = {};
  }
  return {
    ino: st.ino,
    mtimeMs: st.mtimeMs,
    ...(typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0 ? { pid: parsed.pid } : {}),
    ...(typeof parsed.instance_id === 'string' ? { instance_id: parsed.instance_id } : {}),
  };
}

/** Unlinks `file` only while it is still the same inode as `seen`. */
function unlinkIfSame(file: string, seen: OwnerRecord): void {
  try {
    if (lstatSync(file).ino === seen.ino) unlinkSync(file);
  } catch {
    // gone
  }
}
