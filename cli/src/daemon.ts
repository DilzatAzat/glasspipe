import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  alive,
  checkRoot,
  CliError,
  conflict,
  control,
  host,
  inspect,
  type Live,
  occupied,
  stateRoot,
  version,
} from './control.js';

const local = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
export const launcher = local('../../bin/glasspipe.mjs');
export function resource(path: string, dev: string) {
  const packaged = local('../' + path);
  return existsSync(packaged) || existsSync(local('../version.json')) ? packaged : local('../../../' + dev);
}
function serverPath() {
  const override = process.env.GLASSPIPE_SERVER_MODULE;
  if (override) return override.startsWith('file:') ? fileURLToPath(override) : resolve(override);
  return resource('server/server.js', 'server/dist/server.js');
}
export async function runDaemon(port: number, root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  checkRoot(root);
  const { startServer } = await import(pathToFileURL(serverPath()).href);
  const running = await startServer({
    host,
    port,
    stateRoot: root,
    webRoot: resource('web', 'web/dist'),
    mode: 'daemon',
    version,
  }).catch((e: NodeJS.ErrnoException) => {
    if (
      e.code === 'EADDRINUSE' ||
      e.code === 'LOCKED' ||
      e.name === 'DaemonLockError' ||
      e.constructor?.name === 'DaemonLockError'
    ) conflict();
    throw e;
  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    running.close().catch(() => {
      console.error('Daemon shutdown failed');
      process.exitCode = 7;
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const lock = join(stateRoot, 'start.lock');
// Publish a nonempty directory atomically. A stale waiter may only unlink the
// token it saw; rmdir cannot remove a replacement owner's nonempty lock.
function release(name: string, token: string) {
  try {
    unlinkSync(join(name, token));
  } catch {
    return;
  }
  try {
    rmdirSync(name);
  } catch {
    /* already replaced */
  }
}
function reap() {
  const s = lstatSync(lock, { throwIfNoEntry: false });
  if (!s) return;
  if (s.isSymbolicLink() || (process.getuid && s.uid !== process.getuid())) conflict();
  if (s.isFile()) {
    // Older launchers may leave a regular PID file. Our own locks are never files.
    let pid: number | undefined;
    try {
      pid = JSON.parse(readFileSync(lock, 'utf8')).pid;
    } catch {
      /* incomplete */
    }
    if (pid && Number.isInteger(pid) && pid > 0 ? !alive(pid) : Date.now() - s.mtimeMs > 30000) {
      try {
        unlinkSync(lock);
      } catch {
        /* another waiter */
      }
    }
    return;
  }
  if (!s.isDirectory()) conflict();
  const files = readdirSync(lock);
  if (files.length === 0) {
    try {
      rmdirSync(lock);
    } catch {
      /* replaced */
    }
    return;
  }
  const token = files[0];
  if (files.length === 1 && /^\d+\.[a-f0-9-]+$/.test(token) && !alive(Number(token.split('.')[0])))
    release(lock, token);
}
async function locked<T>(work: () => Promise<T>, reuse?: () => Promise<T | undefined>) {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  checkRoot(stateRoot);
  const token = `${process.pid}.${randomUUID()}`;
  const staging = lock + '.' + token;
  mkdirSync(staging, { mode: 0o700 });
  writeFileSync(join(staging, token), '', { flag: 'wx', mode: 0o600 });
  const deadline = Date.now() + 35000;
  let nextProbe = Date.now() + 200;
  let acquired = false;
  try {
    while (!acquired) {
      try {
        renameSync(staging, lock);
        acquired = true;
      } catch (e) {
        if (
          !['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'].includes(
            (e as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw e;
        if (Date.now() >= deadline) throw new CliError(7, '启动锁等待超时');
        try {
          reap();
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        if (reuse && Date.now() >= nextProbe) {
          const ready = await reuse();
          if (ready !== undefined) return ready;
          nextProbe = Date.now() + 250;
        }
        await sleep(30 + Math.random() * 50);
      }
    }
    return await work();
  } finally {
    release(acquired ? lock : staging, token);
  }
}

function compatible(live: Live) {
  if (live.protocol !== 1 || live.state_schema !== 1)
    throw new CliError(7, '协议或数据版本不兼容，请手动升级 Glasspipe。');
}
function older(remote: string) {
  const current = version.split('.').map(Number);
  const [core, pre] = remote.split('+')[0].split('-');
  const nums = core.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (nums[i] !== current[i]) return nums[i] < current[i];
  return !!pre;
}
async function shutdown(live: Live, cmd: 'stop' | 'drain') {
  const deadline = Date.now() + 10000;
  const reply = await control(cmd, live.instance_id, 10000).catch(() => {
    if (Date.now() >= deadline) throw new CliError(7, '优雅退出超时，未强制终止。');
    conflict();
  });
  if (!reply?.ok) conflict();
  while (Date.now() < deadline) {
    if (!alive(live.pid) && !(await control('status'))) return;
    await sleep(50);
  }
  throw new CliError(7, '优雅退出超时，未强制终止。');
}
export async function stopDaemon() {
  if (!existsSync(stateRoot)) return;
  await locked(async () => {
    const info = await inspect();
    if (info.status === 'conflict') conflict();
    if (info.status === 'running') await shutdown(info.live, 'stop');
  });
}
function logFile() {
  const log = join(stateRoot, 'daemon.log');
  const stat = lstatSync(log, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) conflict();
    if (stat.size >= 2 * 1024 * 1024) renameSync(log, log + '.1');
  }
  return openSync(
    log,
    constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
}
async function launch(port: number) {
  const log = logFile();
  let exitCode: number | undefined;
  try {
    const child = spawn(
      process.execPath,
      [launcher, 'daemon', '--host', host, '--port', String(port), '--state-dir', stateRoot],
      {
        cwd: stateRoot,
        detached: true,
        shell: false,
        stdio: ['ignore', log, log],
        env: { ...process.env, PIPELINE_STATE_DIR: stateRoot, GLASSPIPE_SERVER_MODULE: serverPath() },
      },
    );
    child.once('error', () => {
      exitCode = 7;
    });
    child.once('exit', (code) => {
      exitCode = code ?? 7;
    });
    child.unref();
  } finally {
    closeSync(log);
  }
  const deadline = Date.now() + 10000;
  do {
    await sleep(60);
    const info = await inspect(port);
    if (info.status === 'running') {
      compatible(info.live);
      if (info.live.port !== port) conflict();
      if (info.live.state === 'ready') return info.live;
    }
    if (exitCode !== undefined) break;
  } while (Date.now() < deadline);
  if (exitCode === 4 || (exitCode !== undefined && (await occupied(port)))) conflict();
  throw new CliError(7, '守护进程启动失败或超时，请查看 daemon.log。');
}
export async function ensureDaemon(requested?: number): Promise<Live> {
  // Only skip the queue for a fully verified instance that needs no upgrade.
  const reuse = async () => {
    if (!existsSync(join(stateRoot, 'daemon.json'))) return;
    const info = await inspect(requested ?? 3100);
    if (info.status !== 'running') return;
    const { live } = info;
    if (live.state !== 'ready' || (requested !== undefined && live.port !== requested)) return;
    if (live.protocol === 1 && live.state_schema === 1 && !older(live.version)) return live;
  };
  return locked(async () => {
    let port = requested ?? 3100;
    const info = await inspect(port);
    if (info.status === 'conflict') conflict();
    if (info.status === 'running') {
      const live = info.live;
      compatible(live);
      if (requested !== undefined && live.port !== requested) conflict();
      if (live.state !== 'ready') throw new CliError(7, '守护进程正在启动或退出，请稍后重试。');
      if (!older(live.version)) return live;
      port = live.port;
      accessSync(launcher, constants.R_OK);
      accessSync(serverPath(), constants.R_OK);
      if (!process.env.GLASSPIPE_SERVER_MODULE && existsSync(local('../version.json'))) {
        accessSync(local('../web/index.html'), constants.R_OK);
        accessSync(local('../web/glasspipe-manifest.json'), constants.R_OK);
      }
      await shutdown(live, 'drain');
    }
    if (await occupied(port)) conflict();
    // The server owns daemon.lock and publishes fresh metadata under it. Never
    // unlink daemon.json or control.sock based on a point-in-time CLI probe.
    return launch(port);
  }, reuse);
}
