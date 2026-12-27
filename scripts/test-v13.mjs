#!/usr/bin/env node
// npm run test:v13 -- [--no-build] [--filter 'cli|ws|mcp|setup']
// Black-box acceptance: all processes, including npm and Git, get disposable homes.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const launcher = join(root, 'cli/bin/glasspipe.mjs');
const host = '127.0.0.1';
const { values } = parseArgs({ options: { 'no-build': { type: 'boolean' }, filter: { type: 'string' } } });
const filter = new RegExp(values.filter ?? '.', 'i');
const suites = [];
const suite = (name, run) => {
  if (filter.test(name)) suites.push({ name, run });
};
let passed = 0,
  failed = 0,
  interrupted = false;
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => {
    interrupted = true;
  });
function check(label, ok, why = '') {
  if (!ok) throw new Error(`${label}${why ? `: ${why}` : ''}`);
  console.log('  PASS', label);
  passed++;
}
function failure(name, e) {
  console.error(`  FAIL ${name}: ${e.message}\n${e.stack?.split('\n')[1] ?? ''}`);
  failed++;
}
async function until(label, predicate, ms = 12000) {
  const end = Date.now() + ms;
  do {
    if (interrupted) throw Error('interrupted');
    const value = await predicate();
    if (value) return value;
    await sleep(70);
  } while (Date.now() < end);
  throw Error(`${label} timed out (${ms}ms)`);
}
async function parallel(tasks) {
  // Never start cleanup while another registration could still spawn a daemon.
  const done = await Promise.allSettled(tasks);
  const errors = done.filter((x) => x.status === 'rejected');
  for (const error of errors.slice(1)) failure('concurrent operation', error.reason);
  if (errors.length) throw errors[0].reason;
  return done.map((x) => x.value);
}
function load(name) {
  for (const pkg of ['cli', 'server']) {
    const local = createRequire(join(root, pkg, 'package.json'));
    if (fs.existsSync(join(root, pkg, 'node_modules', name.startsWith('@') ? '@modelcontextprotocol/sdk' : 'ws')))
      return local(name);
  }
  throw Error(`Install cli/server dependencies first: ${name}`);
}
const read = (p) => fs.readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));
function write(p, data) {
  fs.mkdirSync(dirname(p), { recursive: true });
  fs.writeFileSync(p, data, { mode: 0o600 });
}
const digest = (b) => createHash('sha256').update(b).digest('hex');
const text = JSON.stringify;
const enc = encodeURIComponent;
const scoped = (path, id) => `${path}${path.includes('?') ? '&' : '?'}project_id=${enc(id)}`;
function tree(dir) {
  // Include ignored files, symlinks, empty directories and Git metadata, not only git status.
  const out = Object.create(null);
  function walk(rel) {
    const file = join(dir, rel),
      s = fs.lstatSync(file, { bigint: true });
    if (s.isDirectory()) {
      out[rel] = `dir:${s.mode}:${s.mtimeNs}`;
      for (const child of fs.readdirSync(file).sort()) walk(join(rel, child));
    } else
      out[rel] =
        `${s.mode}:${s.mtimeNs}:${s.isSymbolicLink() ? fs.readlinkSync(file) : digest(fs.readFileSync(file))}`;
  }
  walk('');
  return out;
}
function environment(dir) {
  const home = join(dir, 'home'),
    state = join(dir, 'state'),
    temp = join(dir, 'tmp');
  for (const p of [home, temp]) fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  const opener = join(dir, 'fake opener');
  write(opener, '#!/bin/sh\nprintf "%s" "$1" > "$HOME/opened"\n');
  fs.chmodSync(opener, 0o700);
  return {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_OPTIONAL_LOCKS: '0',
    npm_config_cache: join(home, 'npm-cache'),
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    PIPELINE_STATE_DIR: state,
    PIPELINE_WATCH_INTERVAL_MS: '400',
    PIPELINE_WATCH_GRACE_MS: '300',
    PIPELINE_CODEX_DIR: join(home, '.codex/sessions'),
    PIPELINE_CLAUDE_DIR: join(home, '.claude/projects'),
    GLASSPIPE_OPEN_CMD: opener,
  };
}
async function command(cmd, args, cwd, env, expected = 0, timeout = 35000) {
  const child = spawn(cmd, args, { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], timeout });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (b) => (stdout += b));
  child.stderr.on('data', (b) => (stderr += b));
  const [code, signal] = await once(child, 'close');
  if (code !== expected)
    throw Error(
      `${args.slice(0, 3).join(' ')}: expected exit ${expected}, got ${code ?? signal}; ${(stderr || stdout).slice(-600)}`,
    );
  return stdout.trim();
}
function npm(env, ...args) {
  const entry = process.env.npm_execpath;
  return command(entry ? process.execPath : 'npm', entry ? [entry, ...args] : args, root, env, 0, 180000);
}
async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}
function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}
async function freePort() {
  const s = createServer();
  const port = await listen(s);
  await closeServer(s);
  return port;
}
function http(port, path, { body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
  // Raw paths and Host are intentional: fetch would normalize traversal cases.
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method,
        agent: false,
        signal: AbortSignal.timeout(15000),
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const bytes = Buffer.concat(chunks),
            raw = bytes.toString();
          let data;
          try {
            data = JSON.parse(raw);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, bytes, raw, data });
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : text(body));
  });
}
async function fixture(dir) {
  const env = environment(dir),
    port = await freePort(),
    state = env.PIPELINE_STATE_DIR,
    home = env.HOME;
  const cleanup = [],
    repos = new Map();
  function git(cwd, ...args) {
    execFileSync('git', args, { cwd, env, stdio: 'pipe', timeout: 10000 });
  }
  function repo(name, tag = name) {
    const path = join(dir, 'repos', name);
    write(join(path, 'src/app.ts'), `export const fixture = ${text(tag)};\n`);
    write(join(path, '.env'), 'TEST_ONLY=not-public\n');
    git(path, 'init', '-q');
    git(path, 'add', '.');
    git(path, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial');
    return path;
  }
  const a = repo('alpha-项目 13', 'SRC_ALPHA_13'),
    b = repo('bravo-project-13', 'SRC_BRAVO_13');
  function observe(...paths) {
    for (const p of paths) if (!repos.has(p)) repos.set(p, tree(p));
  }
  function unchanged(label) {
    for (const [dir, before] of repos) {
      const after = tree(dir);
      const diff = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
        (k) => before[k] !== after[k],
      );
      if (diff.length) throw Error(`${label}: ${dir} changed: ${diff.slice(0, 5).join(', ')}`);
    }
    check(`${label}: ${repos.size} observed repositories unchanged`, repos.size > 0);
  }
  const t = {
    dir,
    state,
    home,
    env,
    port,
    base: `http://${host}:${port}`,
    a,
    b,
    observe,
    unchanged,
    repo,
    git,
    cleanup,
    bin: launcher,
  };
  t.cli = async (args, code = 0, extra = {}) => {
    const raw = await command(process.execPath, [t.bin, ...args], a, { ...env, ...extra }, code);
    if (args.includes('--json') && raw) {
      if (raw.includes('\n')) throw Error('CLI stdout is not a single JSON line');
      return JSON.parse(raw);
    }
    return raw;
  };
  t.status = (code = 0) => t.cli(['status', '--json'], code);
  t.stop = () => t.cli(['stop', '--json']);
  t.open = (p, extra = {}) => t.cli(['--no-open', '--json', '--port', String(port), p], 0, extra);
  t.start = async () => {
    observe(a, b);
    const first = await t.open(a);
    t.instance = first.instance_id;
    t.A = first.project_id;
    check(
      'CLI selects the isolated port + canonical project URL',
      !!t.A && !!t.instance && first.url === `${t.base}/?project=${enc(t.A)}`,
    );
  };
  t.api = async (path, opts = {}, status = 200, code) => {
    const r = await http(port, path, opts);
    check(
      `${opts.method ?? (opts.body === undefined ? 'GET' : 'POST')} ${path} → ${status}${code ? ' ' + code : ''}`,
      r.status === status && r.data !== undefined && (!code || r.data?.code === code),
      `got HTTP ${r.status} ${r.data?.code ?? r.raw.slice(0, 120)}`,
    );
    return r.data;
  };
  t.resolve = async (project_dir) => {
    const r = await http(port, '/api/projects/resolve', { body: { project_dir } });
    check(
      `resolve ${project_dir} → canonical project`,
      [200, 201].includes(r.status) &&
        r.data?.project_dir === project_dir &&
        !!r.data.project_id &&
        r.data.url === `${t.base}/?project=${enc(r.data.project_id)}`,
    );
    return r.data.project_id;
  };
  t.pair = async () => {
    await t.start();
    t.B = await t.resolve(b);
    check('A and B have distinct IDs', t.A !== t.B);
  };
  t.boards = (id) => t.api(scoped('/api/boards', id));
  t.finish = async () => {
    for (const close of cleanup.reverse())
      try {
        await close();
      } catch (e) {
        failure('resource cleanup', e);
      }
    if (fs.existsSync(state))
      try {
        await t.stop();
        check(
          'graceful stop released metadata and socket',
          !fs.existsSync(join(state, 'daemon.json')) && !fs.existsSync(join(state, 'control.sock')),
        );
      } catch (e) {
        failure('graceful daemon stop', e);
      }
    try {
      unchanged('after cleanup');
    } catch (e) {
      failure('repository integrity', e);
    }
  };
  return t;
}

// 1. Cold launch contention, discovery, stop, and a truly offline package.
suite('1 cli lifecycle concurrency', async (t) => {
  const p = t.repo('one/same'),
    q = t.repo('two/same'),
    link = join(t.dir, 'link');
  fs.symlinkSync(p, link, 'dir');
  t.observe(t.a, t.b, p, q);
  check(
    'stopped status=3; discovery does not spawn',
    (await t.status(3)).status === 'stopped' && !fs.existsSync(t.state),
  );
  const foreign = createServer((req, res) => {
      hits.push(req.url);
      res.end('unrelated');
    }),
    hits = [];
  const busy = await listen(foreign);
  try {
    await t.cli(['--port', String(busy), '--no-open', '--json', p], 4);
    check(
      'occupied port=4; foreign server receives no project requests',
      hits.every((path) => path === '/health') && !fs.existsSync(join(t.state, 'daemon.json')),
    );
  } finally {
    await closeServer(foreign);
  }
  fs.mkdirSync(t.state, { recursive: true, mode: 0o700 });
  const metadata = join(t.state, 'daemon.json');
  write(metadata, '{broken');
  check('malformed metadata is stale/conflict=4', ['stale', 'conflict'].includes((await t.status(4)).status));
  write(
    metadata,
    text({
      pid: process.pid,
      host,
      port: t.port,
      version: '1.3.0',
      protocol: 1,
      state_schema: 1,
      instance_id: randomUUID(),
      started_at: new Date().toISOString(),
    }),
  );
  check('unrelated live PID alone is not an instance', (await t.status(4)).status === 'conflict');
  fs.unlinkSync(metadata);
  // Count process launches, not merely the winning /health identity.
  const audit = join(t.dir, 'launches');
  const preload = `import {appendFileSync} from 'node:fs';if(process.argv[2]==='daemon')appendFileSync(${text(audit)},process.pid+'\\n');`;
  const paths = Array.from({ length: 20 }, (_, i) => [p, link, q, p][i % 4]);
  const rows = await parallel(
    paths.map((path) => t.open(path, { NODE_OPTIONS: `--import=data:text/javascript,${enc(preload)}` })),
  );
  const status = await t.status();
  check(
    '20 concurrent CLI calls launch one ready daemon',
    status.status === 'running' &&
      status.port === t.port &&
      !!status.instance_id &&
      rows.every((x) => x.instance_id === status.instance_id) &&
      read(audit).trim() === String(status.pid),
  );
  check(
    'status has protocol, counters and no repository path',
    status.protocol === 1 &&
      ['ws_clients', 'mcp_sessions', 'projects_loaded'].every((k) => Number.isSafeInteger(status[k])) &&
      !text(status).includes(t.dir),
  );
  check(
    'private daemon metadata',
    (fs.statSync(metadata).mode & 0o777) === 0o600 && json(metadata).instance_id === status.instance_id,
  );
  check(
    'same realpath and symlink share ID; same basename is distinct',
    rows[0].project_id !== rows[2].project_id &&
      rows.every(
        (x, i) =>
          x.project_dir === fs.realpathSync(paths[i]) && x.project_id === rows[paths[i] === q ? 2 : 0].project_id,
      ),
  );
  check('exactly one creation per canonical directory', rows.filter((x) => x.created).length === 2);
  const opened = await t.cli(['--json', t.a]);
  check('opener receives validated URL', read(join(t.home, 'opened')) === opened.url);
  const fallback = await t.cli(['--json', t.a], 0, { GLASSPIPE_OPEN_CMD: join(t.dir, 'missing') });
  check('no GUI still yields URL', fallback.url === opened.url);
  t.unchanged('after concurrent registration');
  for (let i = 1; i <= 2; i++) check(`stop #${i} succeeds`, (await t.stop()).status === 'stopped');
  check('stopped after shutdown', (await t.status(3)).status === 'stopped');
});

suite('1 offline npm pack install upgrade', async (t) => {
  t.observe(t.a, t.b);
  const dest = join(t.dir, 'empty install'),
    out = join(t.dir, 'pack');
  fs.mkdirSync(dest);
  fs.mkdirSync(out);
  const [pkg] = JSON.parse(await npm(t.env, 'pack', './cli', '--json', '--pack-destination', out));
  check(
    'CLI tarball includes static, server and Skill entries',
    ['dist/server/server.js', 'dist/web/glasspipe-manifest.json', 'dist/skills/glasspipe/SKILL.md'].every((name) =>
      pkg.files.some((f) => f.path === name),
    ),
  );
  await npm(
    t.env,
    'install',
    '--prefix',
    dest,
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    join(out, pkg.filename),
  );
  t.bin = join(dest, 'node_modules/glasspipe/bin/glasspipe.mjs');
  const installed = join(dest, 'node_modules/.bin/glasspipe');
  check(
    'installed executable reports package version',
    (await command(installed, ['--version'], t.a, t.env)) === pkg.version,
  );
  await t.start();
  const status = await t.status();
  check(
    'offline installation serves UI and reports instance',
    status.instance_id === t.instance &&
      status.version === pkg.version &&
      (await http(t.port, '/')).status === 200,
  );
  check(
    'installed stop succeeds',
    (await t.stop()).status === 'stopped' && (await t.status(3)).status === 'stopped',
  );
  // Only the disposable *installed* copy impersonates an older compatible release.
  const manifest = join(dest, 'node_modules/glasspipe/package.json');
  write(manifest, text({ ...json(manifest), version: '1.2.99' }));
  await t.start();
  const old = t.instance;
  check('compatibility fixture starts old version', (await t.status()).version === '1.2.99');
  const path = scoped('/api/runs', t.A);
  const writeRun = (i) => http(t.port, path, { body: { harness: 'upgrade', title: `upgrade-${i}` } });
  const first = await writeRun(0);
  check('write accepted before upgrade', first.status === 201);
  t.bin = launcher;
  const [fresh, ...writes] = await parallel([
    t.open(t.a),
    ...Array.from({ length: 5 }, (_, i) => writeRun(i + 1)),
  ]);
  check(
    'upgrade changes instance, not port or project',
    fresh.instance_id !== old &&
      fresh.project_id === t.A &&
      fresh.version === pkg.version &&
      (await t.status()).port === t.port,
  );
  check(
    'racing writes accepted or explicitly draining',
    writes.every((r) => r.status === 201 || (r.status === 503 && r.data?.code === 'DAEMON_DRAINING')),
  );
  const persisted = (await t.api(path)).runs;
  check(
    'all acknowledged writes survive drain exactly once',
    [first, ...writes]
      .filter((r) => r.status === 201)
      .every(
        (r) => persisted.filter((run) => run.id === r.data.run.id && run.title === r.data.run.title).length === 1,
      ),
  );
});

async function connect(t, id) {
  const { Client } = load('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = load('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const name = 'fixture-' + randomUUID().slice(0, 8);
  const client = new Client({ name, version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(id ? scoped('/mcp', id) : '/mcp', t.base), {
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.any([options?.signal, AbortSignal.timeout(20000)].filter(Boolean)),
      }),
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await transport.terminateSession();
    } finally {
      await client.close();
    }
  };
  t.cleanup.push(close);
  await client.connect(transport, { timeout: 12000 });
  check(`MCP ${id ?? 'shared'} negotiated session`, !!transport.sessionId);
  async function call(tool, args, error) {
    const reply = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 15000 });
    const raw = reply.content
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('\n');
    check(
      `${tool}(${args.project_id ?? args.project_dir ?? 'unbound'}) ${error ?? 'ok'}`,
      error ? reply.isError === true && text(reply).includes(error) : !reply.isError,
      raw.slice(0, 200),
    );
    if (!error) return reply.structuredContent ?? JSON.parse(raw);
  }
  return { name, client, session: transport.sessionId, call, close };
}
const board = (project_id, title) => ({
  project_id,
  board_id: 'live',
  title: 'Architecture',
  nodes: [{ id: 'api', title, module_path: 'src/app.ts' }],
});
const nodeTitle = (s) => s.boards?.live?.nodes?.find((n) => n.id === 'api')?.title;
const task = { board_id: 'live', node_id: 'api', scope_label: 'api', instruction: 'only-alpha-request' };
async function subscribe(t, id, label, port = t.port) {
  const WS = load('ws');
  const socket = new WS(`ws://${host}:${port}` + scoped('/ws', id), { handshakeTimeout: 6000 });
  const frames = [];
  let error;
  socket.on('error', (e) => (error = e));
  socket.on('message', (msg) => {
    try {
      const frame = JSON.parse(msg);
      if (frame.type !== 'pong') frames.push(frame);
    } catch (e) {
      error = e;
    }
  });
  const close = async () => {
    if (socket.readyState === WS.CLOSED) return;
    const done = new Promise((r) => socket.once('close', r));
    const timer = setTimeout(() => socket.terminate(), 1500);
    socket.close();
    await done;
    clearTimeout(timer);
  };
  t.cleanup.push(close);
  const wait = (desc, match, after = 0) =>
    until(`${label}: ${desc}`, () => {
      if (error) throw error;
      if (socket.readyState >= WS.CLOSING) throw Error(`${label} disconnected`);
      return frames.slice(after).find(match);
    });
  const first = await wait('initial snapshot', () => true);
  check(
    `${label} pinned initial snapshot`,
    first.type === 'snapshot' &&
      first.project_id === id &&
      first.instance_id === t.instance &&
      !!first.stream_id &&
      Number.isSafeInteger(first.seq) &&
      first.seq >= 0,
  );
  const verify = () => {
    check(
      `${label}: all ${frames.length} frames pinned, timestamped and sequential`,
      !error &&
        frames.every(
          (f, i) =>
            f.project_id === id &&
            f.instance_id === t.instance &&
            f.stream_id === first.stream_id &&
            !!f.timestamp &&
            f.seq === first.seq + i,
        ),
    );
  };
  return { frames, wait, first, close, verify };
}
async function rejectWs(t, path, expected, options = {}) {
  const WS = load('ws');
  const code = await new Promise((resolve, reject) => {
    const ws = new WS(t.base.replace('http:', 'ws:') + path, { ...options, handshakeTimeout: 5000 });
    ws.once('unexpected-response', (_, res) => {
      res.resume();
      resolve(res.statusCode);
      ws.terminate();
    });
    ws.once('open', () => {
      ws.terminate();
      resolve(101);
    });
    ws.on('error', reject);
  });
  check(`WS ${path} refused ${expected}`, code === expected, `got ${code}`);
}
function session(t, dir, key) {
  const file = join(t.env.PIPELINE_CODEX_DIR, `rollout-${key}.jsonl`);
  const meta = { type: 'session_meta', payload: { cwd: dir } };
  const item = {
    type: 'response_item',
    timestamp: new Date().toISOString(),
    payload: { type: 'function_call', call_id: key, name: 'read_file', arguments: text({ path: 'src/app.ts' }) },
  };
  write(file, [meta, item].map((x) => text(x)).join('\n') + '\n');
  return file;
}

// 2. Subscribe before mutating. Match specific post-operation content, never sleep
// and assume that the next frame is ours (the index and watcher are asynchronous).
suite('2 ws tabs REST requests rescan runs redaction', async (t) => {
  await t.pair();
  const { A, B } = t;
  const m = await connect(t);
  await m.call('upsert_nodes', board(A, 'initial-A'));
  await m.call('upsert_nodes', board(B, 'initial-B'));
  const [a1, a2, b] = await parallel([subscribe(t, A, 'A1'), subscribe(t, A, 'A2'), subscribe(t, B, 'B')]);
  check(
    'same node IDs, distinct projects and stream baselines',
    nodeTitle(a1.first) === 'initial-A' &&
      nodeTitle(a2.first) === 'initial-A' &&
      nodeTitle(b.first) === 'initial-B' &&
      a1.first.stream_id === a2.first.stream_id,
  );
  const aTabs = [a1, a2];
  async function publish(label, action, match) {
    const offsets = aTabs.map((s) => s.frames.length);
    const result = await action();
    const frames = await parallel(aTabs.map((s, i) => s.wait(label, (f) => match(f, result), offsets[i])));
    check(
      `${label} → ${aTabs.length} A tab(s), same broadcast sequence`,
      frames.every((f) => f.seq === frames[0].seq),
    );
    return result;
  }
  await publish(
    'upsert',
    () => m.call('upsert_nodes', board(A, 'alpha-edit-only')),
    (f) => f.type === 'board_updated' && nodeTitle(f) === 'alpha-edit-only',
  );
  const { request: queued } = await publish(
    'queue',
    () => t.api(scoped('/api/requests', A), { body: task }, 201),
    (f, r) =>
      f.type === 'requests_updated' &&
      f.requests.some((q) => q.id === r.request.id && q.instruction === task.instruction),
  );
  const rescan = await publish(
    'rescan',
    () => t.api(scoped('/api/projects/rescan', A), { body: {} }),
    (f, r) => f.type === 'snapshot' && f.seq === r.seq,
  );
  check('rescan returns A watermark', rescan.project_id === A && Number.isSafeInteger(rescan.seq));
  const secret = 'syntheticRedactionExample12345',
    sensitive = `Bearer ${secret}`;
  const start = { harness: 'suite13', title: `alpha-run ${sensitive}`, trigger: sensitive };
  const created = await publish(
    'start',
    () => t.api(scoped('/api/runs', A), { body: start }, 201),
    (f, r) => f.type === 'runs_updated' && f.runs.some((run) => run.id === r.run.id && run.status === 'running'),
  );
  const id = created.run.id,
    runPath = `/api/runs/${enc(id)}`;
  const span = {
    span_id: 'alpha-step',
    tool_kind: 'file',
    tool_name: 'read',
    title: sensitive,
    input_summary: sensitive,
    output_summary: sensitive,
    decision_reason: sensitive,
    board_id: 'live',
    node_id: 'api',
    status: 'running',
  };
  const postSpan = (body) => t.api(scoped(runPath + '/spans', A), { body }, 201);
  const added = await publish(
    'span',
    () => postSpan(span),
    (f) =>
      f.type === 'runs_updated' && f.runs.some((r) => r.id === id && r.spans.some((s) => s.id === span.span_id)),
  );
  for (const invalid of [
    { ...span, node_id: undefined },
    { ...span, span_id: 'two words' },
  ])
    await t.api(scoped(runPath + '/spans', A), { body: invalid }, 400);
  const finish = { status: 'ok', summary: sensitive };
  const finished = await publish(
    'finish',
    () => t.api(scoped(runPath + '/finish', A), { body: finish }),
    (f) => f.type === 'runs_updated' && f.runs.some((r) => r.id === id && r.status === 'ok'),
  );
  const detail = await t.api(scoped(runPath, A));
  check(
    'completed run auto-closes span with duration',
    detail.run.status === 'ok' &&
      detail.run.spans[0].status === 'ok' &&
      Number.isFinite(detail.run.spans[0].duration_ms),
  );
  for (const [action, body] of [
    ['spans', span],
    ['finish', finish],
  ]) {
    await t.api(scoped(runPath + '/' + action, A), { body }, 409, 'RUN_FINISHED');
    await t.api(scoped('/api/runs/session-codex/' + action, A), { body }, 400);
  }
  await t.api(scoped('/api/runs/session-codex', A), { method: 'DELETE' }, 400);
  check(
    'sensitive fields redacted in responses, WS and persisted runs',
    ![
      created,
      added,
      finished,
      detail,
      a1.frames,
      a2.frames,
      read(join(t.state, 'projects', A, 'runs.json')),
    ].some((x) => text(x).includes(secret)) && detail.run.title.includes('alpha-run'),
  );
  const log = session(t, t.a, 'alpha-session-only');
  await parallel(
    aTabs.map((s) =>
      s.wait('session appears', (f) => f.type === 'runs_updated' && f.runs.some((r) => r.source === 'session')),
    ),
  );
  await publish(
    'session clear',
    () => fs.unlinkSync(log),
    (f) =>
      f.type === 'runs_updated' && f.runs.some((r) => r.id === id) && !f.runs.some((r) => r.source === 'session'),
  );
  await aTabs.shift().close();
  const patch = scoped('/api/requests/' + enc(queued.id), A);
  const edit = { instruction: 'alpha-after-close', expected_revision: queued.revision };
  await publish(
    'A2 after closing A1',
    () => t.api(patch, { method: 'PATCH', body: edit }),
    (f) => f.type === 'requests_updated' && f.requests.some((q) => q.instruction === edit.instruction),
  );
  await t.api(patch, { method: 'PATCH', body: edit }, 409, 'REQUEST_REVISION_CONFLICT');
  const barrier = await t.api(scoped('/api/projects/rescan', B), { body: {} });
  await b.wait('B rescan barrier', (f) => f.type === 'snapshot' && f.seq === barrier.seq);
  const [sa, sb] = await parallel([t.boards(A), t.boards(B)]);
  check(
    'REST A/B state remains isolated',
    nodeTitle(sa) === 'alpha-edit-only' &&
      sa.requests[0].instruction === edit.instruction &&
      sa.runs.some((r) => r.id === id) &&
      nodeTitle(sb) === 'initial-B' &&
      !sb.requests.length &&
      !sb.runs.length,
  );
  check(
    'B receives no A mutations, content or session events',
    b.frames.every(
      (f) =>
        !['board_updated', 'requests_updated', 'runs_updated'].includes(f.type) &&
        (!f.boards || nodeTitle(f) === 'initial-B') &&
        !['alpha-session-only', 'alpha-run', 'alpha-edit-only', task.instruction, edit.instruction, secret].some(
          (tag) => text(f).includes(tag),
        ),
    ),
  );
  for (const tab of [a1, a2, b]) tab.verify();
  t.unchanged('after WS and REST mutations');
});

suite('2 REST selectors mismatch offline recovery', async (t) => {
  await t.pair();
  const { A, B } = t;
  for (const [path, options] of [
    ['/api/activity'],
    ['/api/search?q=api'],
    ['/api/file?path=src/app.ts'],
    ['/api/diff?path=src/app.ts'],
    ['/api/requests'],
    ['/api/requests', { body: task }],
    ['/api/projects/rescan', { body: {} }],
    ['/api/runs'],
    ['/api/runs', { body: { harness: 'test', title: 'must-not-exist' } }],
  ]) {
    await t.api(path, options, 400, 'PROJECT_REQUIRED');
  }
  for (const query of ['project_id=', `project_id=${enc(A)}&project_id=${enc(B)}`]) {
    await t.api('/api/boards?' + query, {}, 400, 'INVALID_SELECTOR');
    await t.api('/api/requests?' + query, { body: task }, 400, 'INVALID_SELECTOR');
    await rejectWs(t, '/ws?' + query, 400);
  }
  await t.api('/api/boards?project_id=missing-13', {}, 404, 'PROJECT_UNKNOWN');
  await rejectWs(t, '/ws?project_id=missing-13', 404);
  const registry = join(t.state, 'projects.json'),
    before = read(registry);
  await t.api('/api/projects/resolve', { body: { project_id: A, project_dir: t.b } }, 409, 'PROJECT_MISMATCH');
  check('mismatch has no registry side effects', read(registry) === before);
  for (const [id, tag] of [
    [A, 'SRC_ALPHA_13'],
    [B, 'SRC_BRAVO_13'],
  ]) {
    const file = await t.api(scoped('/api/file?path=src/app.ts', id));
    check(`source ${id} pinned to correct path`, text(file).includes(tag));
    const s = await t.boards(id);
    check(`failed selectors did not mutate ${id}`, s.project_id === id && !s.requests.length && !s.runs.length);
  }
  const parked = join(t.dir, 'offline');
  fs.renameSync(t.b, parked);
  try {
    await t.api(scoped('/api/boards', B), {}, 503, 'PROJECT_OFFLINE');
    await rejectWs(t, scoped('/ws', B), 503);
    const listing = await t.api('/api/projects');
    check(
      'offline project remains listed',
      listing.projects.some((p) => p.project_id === B && p.online === false),
    );
    check('other project remains live', (await t.boards(A)).project_id === A);
  } finally {
    fs.renameSync(parked, t.b);
  }
  check('reconnected directory retains ID', (await t.resolve(t.b)) === B && (await t.boards(B)).project_id === B);
});

suite('2 import legacy read-only migration restart', async (t) => {
  const file = join(t.a, '.pipeline/boards.json');
  const original = {
    board_id: 'live',
    title: 'Imported',
    nodes: [],
    edges: [],
    updated_at: new Date().toISOString(),
  };
  write(file, text({ version: 1, boards: { live: original } }));
  const before = tree(t.a);
  await t.start();
  const id = t.A,
    dir = join(t.state, 'projects', id);
  check(
    'legacy board visible and copied externally',
    (await t.boards(id)).boards.live.title === original.title &&
      json(join(dir, 'boards.json')).boards.live.title === original.title &&
      !!json(join(dir, 'meta.json')).imported_from,
  );
  const m = await connect(t);
  await m.call('upsert_nodes', board(id, 'post-import-update'));
  await m.close();
  await t.stop();
  await t.start();
  check(
    'restart never reimports over updated external store',
    id === t.A && nodeTitle(await t.boards(id)) === 'post-import-update',
  );
  check('legacy file bytes, mtime and directory preserved', isDeepStrictEqual(before, tree(t.a)));
});

suite('2 ownership sibling git worktree and nested sessions', async (t) => {
  const siblings = [join(t.dir, 'one/wt'), join(t.dir, 'two/wt')],
    nested = t.repo('alpha-项目 13/nested', 'SRC_NESTED');
  for (const sibling of siblings) t.git(t.a, 'worktree', 'add', '-q', '--detach', sibling, 'HEAD');
  const paths = [t.a, ...siblings, nested];
  for (const [i, path] of paths.entries()) write(join(path, `dirty-${i}.ts`), '// dirty fixture\n');
  t.observe(...paths);
  await t.start();
  const ids = [t.A];
  for (const dir of paths.slice(1)) ids.push(await t.resolve(dir));
  check('worktree and nested registrations distinct', new Set(ids).size === paths.length);
  const tabs = await parallel(ids.map((id, i) => subscribe(t, id, `repo-${i}`)));
  for (const [i, path] of paths.entries()) session(t, path, `fixture-event-${i}`);
  await parallel(
    ids.map(async (id, i) => {
      const active = await until(`session event ${i}`, async () => {
        const response = await http(t.port, scoped('/api/activity', id));
        const activity = response.data?.activity;
        return activity?.live_events?.some((e) => e.id.includes(`fixture-event-${i}`)) && activity;
      });
      check(
        `repository ${i}: sees only its dirty paths`,
        active.dirty_files.includes(`dirty-${i}.ts`) &&
          !active.dirty_files.some((f) => paths.some((_, j) => i !== j && f.endsWith(`dirty-${j}.ts`))),
      );
      check(
        `repository ${i}: only its own session`,
        paths.every((_, j) => i === j || !text(active.live_events).includes(`fixture-event-${j}`)),
      );
      tabs[i].verify();
    }),
  );
});

// 3. Stateful HTTP MCP (including shared-session races) and a separate real stdio pipe.
suite('3 mcp shared pinned prompts expired sessions', async (t) => {
  await t.start();
  const m = await connect(t);
  const [ra, rb, ca, cb] = await parallel([
    m.call('resolve_project', { project_dir: t.a }),
    m.call('resolve_project', { project_dir: t.b }),
    m.call('get_cold_start_context', { project_dir: t.a }),
    m.call('get_cold_start_context', { project_dir: t.b }),
  ]);
  const A = ra.project_id,
    B = rb.project_id;
  check(
    'concurrent resolves and cold starts pin paths, IDs and URLs',
    A === t.A &&
      B &&
      B !== A &&
      [
        [ra, ca, t.a],
        [rb, cb, t.b],
      ].every(([r, c, path]) =>
        [r, c].every(
          (x) =>
            x.project_id === r.project_id &&
            x.project_dir === path &&
            x.url === `${t.base}/?project=${enc(r.project_id)}`,
        ),
      ),
  );
  const projects = [
    [A, 'MCP_ALPHA'],
    [B, 'MCP_BRAVO'],
  ];
  await parallel(
    projects.map(async ([id, title]) => {
      const edit = await m.call('upsert_nodes', board(id, title));
      const result = await m.call('get_pipeline_context', { project_id: id, board_id: 'live' });
      check(
        `concurrent read/write ${id} stays pinned`,
        edit.project_id === id &&
          result.project_id === id &&
          result.board.nodes.find((n) => n.id === 'api')?.title === title,
      );
    }),
  );
  await m.call('get_pipeline_context', { board_id: 'live' }, 'PROJECT_REQUIRED');
  await m.call('upsert_nodes', board(undefined, 'denied'), 'PROJECT_REQUIRED');
  const pinned = await connect(t, A);
  check(
    'fixed MCP endpoint supplies its own ID',
    (await pinned.call('get_pipeline_context', { board_id: 'live' })).project_id === A,
  );
  await pinned.call('upsert_nodes', board(B, 'denied'), 'PROJECT_MISMATCH');
  const [sa, sb] = await parallel([t.boards(A), t.boards(B)]);
  check('rejected MCP writes had no effects', nodeTitle(sa) === 'MCP_ALPHA' && nodeTitle(sb) === 'MCP_BRAVO');
  check(
    'per-project MCP client presence',
    sa.mcp_clients.includes(pinned.name) &&
      sa.mcp_clients.includes(m.name) &&
      sb.mcp_clients.includes(m.name) &&
      !sb.mcp_clients.includes(pinned.name),
  );
  const prompts = (await m.client.listPrompts()).prompts;
  const context = [ra, rb].flatMap((r) => [r.project_dir, r.project_name, r.project_id]);
  for (const name of ['map_entry_flow', 'map_project', 'design_blueprint', 'glasspipe_next']) {
    const item = prompts.find((p) => p.name === name);
    check(`${name} listed`, !!item);
    const unbound = text((await m.client.getPrompt({ name, arguments: {} })).messages);
    check(
      `${name}: empty selector returns only safe guidance`,
      unbound.includes('get_cold_start_context') &&
        unbound.includes('project_dir') &&
        !context.some((s) => s && unbound.includes(s)),
    );
    const args =
      name === 'map_entry_flow'
        ? { entry_path: 'src/app.ts', entry_label: 'entry' }
        : name === 'design_blueprint'
          ? { idea: 'Fixture' }
          : {};
    for (const [own, other] of [
      [ra, rb],
      [rb, ra],
    ]) {
      const message = text(
        (await m.client.getPrompt({ name, arguments: { ...args, project_id: own.project_id } })).messages,
      );
      check(
        `${name} scoped to ${own.project_id}`,
        [own.project_id, own.project_dir, own.project_name].some((x) => x && message.includes(x)) &&
          ![other.project_dir, other.project_id, other.project_name].some((x) => x && message.includes(x)),
      );
    }
  }
  await pinned.close();
  await m.close();
  for (const sid of [randomUUID(), m.session]) {
    const response = await t.api(
      '/mcp',
      {
        headers: { Accept: 'application/json, text/event-stream', 'mcp-session-id': sid },
        body: {
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: 'upsert_nodes', arguments: board(B, 'denied') },
        },
      },
      404,
    );
    check('invalid session requires new handshake', response.jsonrpc === '2.0' && !!response.error);
  }
  const after = await t.boards(B);
  check(
    'session DELETE releases presence, no stateless write',
    !after.mcp_clients.includes(m.name) && nodeTitle(after) === 'MCP_BRAVO',
  );
});

suite('3 stdio glasspipe mcp', async (t) => {
  await t.start();
  const child = spawn(process.execPath, [t.bin, 'mcp'], { env: t.env, cwd: t.a, stdio: 'pipe', timeout: 35000 });
  const done = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.on('error', () => {});
  t.cleanup.push(async () => {
    child.stdin.end();
    await done;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(method, params, id) {
    child.stdin.write(text({ jsonrpc: '2.0', id, method, params }) + '\n');
  }
  async function rpc(method, params) {
    send(method, params, ++id);
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error(`stdio closed before ${method}: ${stderr.slice(-250)}`);
      const reply = JSON.parse(line.value);
      if (reply.jsonrpc === '2.0' && reply.method && reply.id === undefined) continue;
      check(
        `stdio ${method} JSON-RPC result`,
        reply.jsonrpc === '2.0' && reply.id === id && !!reply.result && !reply.error,
        text(reply.error),
      );
      return reply.result;
    }
  }
  const hello = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    clientInfo: { name: 'stdio-fixture', version: '1.0' },
    capabilities: {},
  });
  check('stdio advertises tools and prompts', hello.capabilities.tools && hello.capabilities.prompts);
  send('notifications/initialized', {});
  check(
    'stdio exposes resolve_project',
    (await rpc('tools/list', {})).tools.some((x) => x.name === 'resolve_project'),
  );
  const result = await rpc('tools/call', { name: 'resolve_project', arguments: { project_dir: t.a } });
  const project = result.structuredContent ?? JSON.parse(result.content[0].text);
  check(
    'stdio resolution matches HTTP identity',
    !result.isError && project.project_id === t.A && project.project_dir === t.a,
  );
  child.stdin.end();
  const [exit] = await done;
  check(
    'EOF exits cleanly with protocol-only stdout',
    exit === 0 && (await lines.next()).done,
    stderr.slice(-200),
  );
  const s = await t.status();
  check(
    'daemon survives EOF without MCP session',
    s.status === 'running' && s.instance_id === t.instance && s.mcp_sessions === 0,
  );
});

// 4. Test the actual published bytes, not source files or the Vite dev page.
suite('4 static assets HTTP WS policy', async (t) => {
  await t.start();
  const index = await http(t.port, '/');
  for (const path of ['/', '/?project=' + enc(t.A), '/index.html']) {
    const { status, headers: h, raw } = await http(t.port, path);
    check(
      `${path} HTML shell`,
      status === 200 && raw === index.raw && /text\/html/i.test(h['content-type']) && /<html/i.test(raw),
    );
    check(
      `${path} cache + browser policy`,
      h['cache-control'] === 'no-cache' &&
        h['x-content-type-options'] === 'nosniff' &&
        h['referrer-policy'] === 'no-referrer' &&
        /frame-ancestors\s+'none'/.test(h['content-security-policy']),
    );
  }
  check('release manifest is private', (await http(t.port, '/glasspipe-manifest.json')).status === 404);
  const assets = json(join(root, 'cli/dist/web/glasspipe-manifest.json')).files.filter((f) =>
    f.path.startsWith('assets/'),
  );
  check(
    'manifest includes bundled JS and CSS',
    assets.some((a) => a.path.endsWith('.js')) && assets.some((a) => a.path.endsWith('.css')),
  );
  for (const a of assets) {
    const url = '/' + a.path;
    const response = await http(t.port, url);
    const mime = response.headers['content-type']?.split(';')[0];
    const js = /^(text|application)\/javascript$/;
    check(
      `${url} MIME, immutable and digest`,
      response.status === 200 &&
        (a.path.endsWith('.js') ? js.test(mime) : mime === a.mime) &&
        /immutable/.test(response.headers['cache-control']) &&
        response.bytes.length === a.size &&
        digest(response.bytes) === a.sha256,
    );
  }
  const head = await http(t.port, '/', { method: 'HEAD' });
  check('HEAD no body', head.status === 200 && !head.bytes.length);
  for (const path of [
    '/../index.html',
    '/%2e%2e/index.html',
    '/.hidden',
    '/assets/.hidden',
    '/' + assets[0].path + '.map',
    '/assets/',
    '/not-a-route',
  ]) {
    const r = await http(t.port, path);
    check(
      `no traversal, hidden, source map or fallback: ${path}`,
      [403, 404].includes(r.status),
      `got ${r.status}`,
    );
  }
  await t.api('/api/nope', {}, 404, 'NOT_FOUND');
  check('plain GET /ws requires upgrade', (await http(t.port, '/ws')).status === 426);
  check('POST static rejected', (await http(t.port, '/', { body: {} })).status === 405);
  for (const [path, headers] of [
    ['/', { Host: `invalid.example:${t.port}` }],
    ['/health', { Origin: 'null' }],
    ['/api/boards', { 'Sec-Fetch-Site': 'cross-site' }],
    ['/mcp', { Origin: 'https://invalid.example' }],
  ]) {
    const r = await http(t.port, path, { headers });
    check(
      `${path} rejects ${Object.keys(headers)[0]}`,
      (headers.Host ? [400, 403, 421] : [403]).includes(r.status) &&
        r.headers['access-control-allow-origin'] !== '*',
      `got ${r.status}`,
    );
  }
  await rejectWs(t, scoped('/ws', t.A), 403, { origin: 'null' });
  await t.api(scoped('/api/requests', 'demo'), { body: task }, 403, 'DEMO_READ_ONLY');
  await t.api(scoped('/api/file?path=.env', t.A), {}, 403);
  const health = await t.api('/health');
  check(
    'health contains only public fields',
    health.service === 'glasspipe' &&
      health.instance_id === t.instance &&
      isDeepStrictEqual(Object.keys(health).sort(), [
        'instance_id',
        'ok',
        'port',
        'protocol',
        'service',
        'state',
        'version',
      ]),
  );
});

suite('4 setup four clients conflict rollback undo', async (t) => {
  t.observe(t.a, t.b);
  // No host executable discovery (not even a native `claude mcp add`).
  const safePath = join(t.home, 'fixture bin');
  fs.mkdirSync(safePath);
  const setup = (args, code = 0) => t.cli(['setup', '--json', ...args], code, { PATH: safePath });
  const configs = ['.codex/config.toml', '.claude.json', '.cursor/mcp.json', '.gemini/config/mcp_config.json'].map(
    (p) => join(t.home, p),
  );
  const skills = ['.agents', '.claude', '.cursor', '.gemini/config'].map((p) =>
    join(t.home, p, 'skills/glasspipe/SKILL.md'),
  );
  const toml = '# preserve\n[mcp_servers.other]\ncommand = "keep-other"\n';
  const jsonc = '{\n  // preserve\n  "theme": "local",\n  "mcpServers": {"other": {"command": "keep-other"}}\n}\n';
  const originals = configs.map((p, i) => {
    const data = i ? jsonc : toml;
    write(p, data);
    return data;
  });
  const before = tree(t.home);
  for (const args of [[], ['--dry-run', '--yes']])
    check(
      'plan mode cannot mutate HOME',
      (await setup(args)).mode === 'plan' && isDeepStrictEqual(before, tree(t.home)),
    );
  const result = await setup(['--yes']);
  check(
    'four clients detected and applied',
    result.mode === 'apply' &&
      result.clients.length === 4 &&
      ['codex', 'claude', 'cursor', 'agy'].every((id) =>
        result.clients.some((c) => c.client === id && c.detected && c.status === 'applied'),
      ),
  );
  check(
    'private receipt under isolated state',
    result.receiptPath.startsWith(join(t.state, 'setup') + '/') &&
      (fs.statSync(result.receiptPath).mode & 0o777) === 0o600,
  );
  for (const [i, file] of configs.entries()) {
    const src = read(file);
    const name = result.clients[i].client;
    check(`${name}: retains comment and other server`, src.includes('preserve') && src.includes('keep-other'));
    if (!i) {
      check(
        'Codex TOML stdio entry',
        src.includes('[mcp_servers.glasspipe]') &&
          src.includes(process.execPath) &&
          src.includes(t.bin) &&
          src.includes('"mcp"'),
      );
    } else {
      const doc = JSON.parse(src.replace('// preserve', ''));
      check(
        `${name}: exact stdio entry and unrelated keys`,
        doc.theme === 'local' &&
          doc.mcpServers.other.command === 'keep-other' &&
          isDeepStrictEqual(doc.mcpServers.glasspipe, {
            ...(i === 1 ? { type: 'stdio' } : {}),
            command: process.execPath,
            args: [t.bin, 'mcp'],
          }),
      );
    }
  }
  const skill = read(join(root, 'skills/glasspipe/SKILL.md'));
  check(
    'Cursor shares Codex Skill; all three copies match',
    !fs.existsSync(skills[2]) && [0, 1, 3].every((i) => read(skills[i]) === skill),
  );
  const applied = tree(t.home);
  const again = await setup(['--yes']);
  check(
    'second setup all noop, file bytes and mtimes unchanged',
    again.clients.length === 4 &&
      again.clients.every((c) => c.status === 'noop') &&
      isDeepStrictEqual(applied, tree(t.home)),
  );
  const edited = skill + '\nHand edit\n';
  write(skills[1], edited);
  const conflict = await setup(['--yes'], 6);
  check(
    'custom Skill conflict never overwritten',
    conflict.clients.some((c) => c.client === 'claude' && c.status === 'conflict') && read(skills[1]) === edited,
  );
  const undo = await setup(['--undo', result.receiptPath, '--yes'], 6);
  check(
    'undo skips modified Skill and only removes matching items',
    undo.mode === 'undo' &&
      undo.clients.some((c) => c.status === 'skipped') &&
      configs.every((p, i) => read(p) === originals[i]) &&
      read(skills[1]) === edited &&
      [0, 2, 3].every((i) => !fs.existsSync(skills[i])),
  );
  write(configs[2], '{broken');
  await setup(['--client', 'cursor', '--yes'], 6);
  check('damaged JSON preserved', read(configs[2]) === '{broken');
  write(configs[2], jsonc);
  write(configs[2] + '.lock', 'held');
  await setup(['--client', 'cursor', '--yes'], 6);
  check('busy configuration preserved', read(configs[2]) === jsonc && !fs.existsSync(skills[2]));
  fs.unlinkSync(configs[2] + '.lock');
  fs.unlinkSync(skills[1]);
  write(configs[1], '{}\n');
  // A fixture native writer simulates a concurrent change and command failure.
  const fake = join(safePath, 'claude');
  write(fake, '#!/bin/sh\nprintf \'{"thirdParty":true}\\n\' > "$HOME/.claude.json"\nexit 1\n');
  fs.chmodSync(fake, 0o700);
  await setup(['--yes'], 6);
  check(
    'rollback removes earlier additions without clobbering external edit',
    read(configs[0]) === toml && !fs.existsSync(skills[0]) && json(configs[1]).thirdParty === true,
  );
  const cursor = await setup(['--client', 'cursor', '--yes']);
  check('without a shared Skill Cursor installs its own', read(skills[2]) === skill);
  const clean = await setup(['--undo', cursor.receiptPath, '--yes']);
  check(
    'unmodified transaction can be fully undone',
    clean.mode === 'undo' && read(configs[2]) === jsonc && !fs.existsSync(skills[2]),
  );
});

suite('4 dev proxy and web route stream guards', async (t) => {
  const web = join(root, 'web');
  let port;
  do {
    port = await freePort();
  } while (port === t.port);
  const devOrigin = `http://${host}:${port}`;
  t.env.GLASSPIPE_DEV_ORIGINS = devOrigin;
  await t.pair();
  // Launch the project's real dev server; the runner never imports Vite or React.
  const dev = spawn(
    process.execPath,
    [join(web, 'node_modules/vite/bin/vite.js'), '--host', host, '--port', String(port), '--strictPort'],
    { cwd: web, env: { ...t.env, PORT: String(t.port) }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  dev.stdout.on('data', (c) => (log += c));
  dev.stderr.on('data', (c) => (log += c));
  const closed = once(dev, 'close');
  t.cleanup.push(async () => {
    if (dev.exitCode === null) dev.kill('SIGTERM');
    await closed;
  });
  await until('Vite ready', async () => {
    if (dev.exitCode !== null) throw Error(log.slice(-500));
    try {
      return (await http(port, '/health')).data?.instance_id === t.instance;
    } catch {
      return false;
    }
  });
  check(
    'Vite /health + /api Host rewrite',
    (await http(port, scoped('/api/boards', t.A))).data?.project_id === t.A,
  );
  const invalid = await http(port, '/mcp', {
    headers: { 'mcp-session-id': randomUUID(), Accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 },
  });
  check('Vite /mcp forwards expired session', invalid.status === 404 && invalid.data?.jsonrpc === '2.0');
  const tab = await subscribe(t, t.B, 'Vite B', port);
  tab.verify();
  const a = await t.boards(t.A),
    b = await t.boards(t.B);
  // Compile only the product's pure route and stream helpers into the fixture.
  // This is not a browser emulator: the only history surface needed is EventTarget.
  const dir = join(t.dir, 'web-logic');
  write(join(dir, 'package.json'), '{"type":"module"}');
  await command(
    process.execPath,
    [
      join(web, 'node_modules/typescript/bin/tsc'),
      '--noCheck',
      '--target',
      'ES2022',
      '--module',
      'ESNext',
      '--outDir',
      dir,
      'src/projectRoute.ts',
      'src/boardStream.ts',
    ],
    web,
    t.env,
  );
  const route = await import(pathToFileURL(join(dir, 'projectRoute.js')));
  const { mergeFrame } = await import(pathToFileURL(join(dir, 'boardStream.js')));
  const history = [route.projectHref(t.A)],
    events = [];
  const window = new EventTarget();
  window.history = { pushState: (_s, _t, url) => history.push(url) };
  globalThis.window = window;
  try {
    const off = route.subscribeProjectRoute(() =>
      events.push(route.parseProjectRoute(new URL(history.at(-1), t.base).search).projectId),
    );
    route.pushProjectUrl(t.B);
    history.pop();
    window.dispatchEvent(new Event('popstate'));
    off();
    check('pushState switch and popstate restore correct tab', isDeepStrictEqual(events, [t.B, t.A]));
    check(
      'blank and duplicate routes never become default',
      ['?project=', '?project=x&project=y'].every((s) => route.parseProjectRoute(s).kind === 'invalid'),
    );
  } finally {
    delete globalThis.window;
  }
  const delta = { ...a, type: 'requests_updated' };
  check(
    'wrong-project snapshot/delta, stale seq and stale stream rejected',
    !mergeFrame(a, { ...b, type: 'snapshot' }) &&
      !mergeFrame(a, { ...delta, project_id: t.B, seq: a.seq + 1 }) &&
      !mergeFrame(a, delta) &&
      !mergeFrame(a, { ...delta, stream_id: 'retired', seq: a.seq + 1 }),
  );
  check(
    'gap requires full refresh; consecutive seq accepted',
    mergeFrame(a, { ...delta, seq: a.seq + 2 }) === 'gap' &&
      mergeFrame(a, { ...delta, seq: a.seq + 1 })?.seq === a.seq + 1,
  );
});

async function main() {
  if (!suites.length) throw Error('No matching test groups');
  // Short UNIX socket paths even on machines with a very long macOS TMPDIR.
  const temp = fs.realpathSync(fs.mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'gp13-')));
  try {
    if (!values['no-build']) {
      console.log('Building V1.3 release…');
      await npm(environment(join(temp, 'build')), 'run', 'build:release');
    }
    check(
      'built CLI available',
      fs.existsSync(launcher) && fs.existsSync(join(root, 'cli/dist/cli/cli.js')),
      'merge CLI and run npm run build:release',
    );
    for (const [i, { name, run }] of suites.entries()) {
      if (interrupted) break;
      console.log(`\n[${name}]`);
      let t;
      try {
        t = await fixture(join(temp, String(i)));
        await run(t);
      } catch (e) {
        failure(name, e);
      } finally {
        await t?.finish();
      }
    }
    if (interrupted) throw Error('Interrupted; cleanup requested');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}
try {
  await main();
} catch (e) {
  failure('suite', e);
}
console.log(`\nV1.3: ${passed} PASS, ${failed} FAIL`);
if (failed) process.exitCode = 1;
