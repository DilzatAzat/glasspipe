import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const host = '127.0.0.1';
export const stateRoot = resolve(process.env.PIPELINE_STATE_DIR || join(homedir(), '.glasspipe'));
export const version: string = JSON.parse(
  readFileSync(
    new URL(import.meta.url.endsWith('.ts') ? '../package.json' : '../../package.json', import.meta.url),
    'utf8',
  ),
).version;
export const origin = (port: number) => `http://${host}:${port}`;
export class CliError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
  ) {
    super(message);
  }
}
export function conflict(): never {
  throw new CliError(4, '端口被占用或实例身份不符。请检查 glasspipe status，或在未启动时指定 --port。');
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export function checkRoot(path: string) {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s && (!s.isDirectory() || (process.getuid && (s.uid !== process.getuid() || s.mode & 0o022))))
    conflict();
}
const metadata = join(stateRoot, 'daemon.json');
const pipe =
  process.platform === 'win32'
    ? `\\\\.\\pipe\\glasspipe-${createHash('sha256').update(stateRoot).digest('hex').slice(0, 24)}`
    : join(stateRoot, 'control.sock');
export type Identity = {
  pid: number;
  host: string;
  port: number;
  version: string;
  protocol: number;
  state_schema: number;
  instance_id: string;
  started_at: string;
};
export type Live = Identity & {
  state: 'starting' | 'ready' | 'draining';
  ws_clients: number;
  mcp_sessions: number;
  projects_loaded: number;
};
export type Inspection = { status: 'running'; live: Live } | { status: 'stopped' | 'stale' | 'conflict' };

function readMetadata(): Identity | null | undefined {
  const s = lstatSync(metadata, { throwIfNoEntry: false });
  if (!s) return undefined;
  if (
    !s.isFile() ||
    s.nlink !== 1 ||
    (process.getuid && (s.uid !== process.getuid() || (s.mode & 0o777) !== 0o600))
  )
    conflict();
  if (s.size > 16384) return null;
  let m: Identity;
  try {
    m = JSON.parse(readFileSync(metadata, 'utf8'));
  } catch {
    return null;
  }
  if (
    !m ||
    !Number.isInteger(m.pid) ||
    m.pid < 1 ||
    m.pid > 0x7fffffff ||
    m.host !== host ||
    !Number.isInteger(m.port) ||
    m.port < 1 ||
    m.port > 65535 ||
    typeof m.instance_id !== 'string' ||
    !m.instance_id ||
    !Number.isInteger(m.protocol) ||
    !Number.isInteger(m.state_schema) ||
    typeof m.version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(m.version) ||
    typeof m.started_at !== 'string'
  )
    return null;
  return m;
}

// Only ENOENT / ECONNREFUSED proves absence. Timeouts and malformed replies are not permission to start.
export function control(
  cmd: 'status' | 'stop' | 'drain',
  expected_instance_id?: string,
  timeout = 1000,
): Promise<(Live & { ok: boolean }) | null> {
  if (process.platform !== 'win32') {
    const s = lstatSync(pipe, { throwIfNoEntry: false });
    if (!s) return Promise.resolve(null);
    if (!s.isSocket() || s.uid !== process.getuid!() || s.mode & 0o077) conflict();
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipe);
    const fail = () => {
      socket.destroy();
      reject(new CliError(4, '控制通道无响应或身份不符'));
    };
    const timer = setTimeout(fail, timeout);
    let data = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ cmd, expected_instance_id }) + '\n'));
    socket.on('data', (chunk) => {
      data += chunk;
      if (data.length > 16384) return fail();
      const end = data.indexOf('\n');
      if (end < 0) return;
      try {
        const msg = JSON.parse(data.slice(0, end));
        if (!msg || typeof msg.ok !== 'boolean') return fail();
        resolve(msg);
        socket.destroy();
      } catch {
        fail();
      }
    });
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') resolve(null);
      else fail();
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (!data.includes('\n')) fail();
    });
  });
}

export function occupied(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host, port });
    const finish = (busy: boolean) => {
      sock.destroy();
      resolve(busy);
    };
    sock.setTimeout(700, () => finish(true));
    sock.once('connect', () => finish(true));
    sock.once('error', (e: NodeJS.ErrnoException) => finish(e.code !== 'ECONNREFUSED'));
  });
}
// For project registration, bind the POST to the exact connection that proved
// /health. If the daemon exits between the two requests, never send the path
// to a replacement listener. Node's HTTP client also never follows redirects.
function httpJson(port: number, agent?: Agent, post?: { socket: Socket; dir: string }) {
  return new Promise<{ status: number; body: Record<string, unknown>; socket: Socket }>((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        agent,
        signal: AbortSignal.timeout(post ? 10000 : 1200),
        method: post ? 'POST' : 'GET',
        path: post ? '/api/projects/resolve' : '/health',
        headers: post ? { 'Content-Type': 'application/json' } : undefined,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 65536) res.destroy(new Error('Invalid response size'));
        });
        res.once('error', reject);
        res.once('end', () => {
          try {
            resolve({ status: res.statusCode!, body: JSON.parse(text), socket: req.socket! });
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.once('error', reject);
    req.once('socket', (socket) => {
      if (post && socket !== post.socket) {
        req.destroy(new CliError(4, '项目登记前连接已改变。'));
        return;
      }
      req.end(post ? JSON.stringify({ project_dir: post.dir }) : undefined);
    });
  });
}
async function health(live: Live, agent?: Agent) {
  const { status, body, socket } = await httpJson(live.port, agent);
  const ready = live.state === 'ready';
  if (
    status !== (ready ? 200 : 503) ||
    (ready && body.ok !== true) ||
    body.service !== 'glasspipe' ||
    body.state !== live.state ||
    body.port !== live.port ||
    body.version !== live.version ||
    body.protocol !== live.protocol ||
    body.instance_id !== live.instance_id
  )
    conflict();
  return socket;
}
export async function resolveProject(live: Live, dir: string) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const socket = await health(live, agent);
    const { status, body } = await httpJson(live.port, agent, { socket, dir });
    if ([400, 403, 404].includes(status) || body.code === 'PROJECT_OFFLINE')
      throw new CliError(5, '无法登记项目目录。');
    if (status !== 200 && status !== 201) throw new CliError(7, '项目登记失败，请检查服务状态。');
    return body;
  } finally {
    agent.destroy();
  }
}
export async function inspect(defaultPort?: number): Promise<Inspection> {
  try {
    checkRoot(stateRoot);
    const m = readMetadata();
    const ipc = await control('status');
    if (!ipc) {
      const port = m?.port ?? defaultPort;
      if ((m && alive(m.pid)) || (port && (await occupied(port)))) conflict();
      return {
        status:
          m !== undefined ||
          existsSync(join(stateRoot, 'daemon.lock')) ||
          existsSync(join(stateRoot, 'control.sock'))
            ? 'stale'
            : 'stopped',
      };
    }
    if (!m || !ipc.ok || !alive(m.pid) || !['ready', 'starting', 'draining'].includes(ipc.state)) conflict();
    for (const key of [
      'pid',
      'host',
      'port',
      'version',
      'protocol',
      'state_schema',
      'instance_id',
      'started_at',
    ] as const) {
      if (m[key] !== ipc[key]) conflict();
    }
    const { ws_clients, mcp_sessions, projects_loaded, state } = ipc;
    if (![ws_clients, mcp_sessions, projects_loaded].every((n) => Number.isSafeInteger(n) && n >= 0))
      conflict();
    const live = { ...m, ws_clients, mcp_sessions, projects_loaded, state };
    await health(live);
    return { status: 'running', live };
  } catch {
    return { status: 'conflict' };
  }
}
