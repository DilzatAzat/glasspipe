#!/usr/bin/env node
// Run after build:release. Only disposable repositories, sessions and daemon state.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startServer } from '../cli/dist/server/server.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(root, 'cli/package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const WebSocket = require('ws');
const read = (file) => readFileSync(file, 'utf8');
const uri = 'ui://glasspipe/viewer';
const mimeType = 'text/html;profile=mcp-app';
const capabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } };
const html = read(join(root, 'cli/dist/mcp-app/viewer.html'));
const banned = /锚点|处待核对|定位失效|扫描发现|分支续接|任务包|存为备忘/;
for (const dir of ['server/src', 'cli/src', 'web/src', 'cli/dist']) {
  for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    assert.ok(!banned.test(read(path)), `Banned copy: ${path}`);
  }
}
assert.ok(html === read(join(root, 'server/dist/mcp-app/viewer.html')));
assert.ok(/window\.__GLASSPIPE_HOST__ = \{ mode: 'mcp-app', logo: 'data:image\/svg\+xml;base64,/.test(html));
assert.ok(html.includes('<style>') && html.includes('<script type="module">'));
assert.equal(html.match(/<\/script>/gi)?.length, 2);
assert.equal(html.match(/<\/style>/gi)?.length, 1);
assert.ok(!/<link\b|<script\b[^>]*\bsrc\s*=|\/pipeline\.svg/i.test(html));
console.log('PASS single-file release, inline assets and copy checks');

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'gp-app-')));
const stateRoot = join(temp, 'state');
const a = join(temp, 'alpha');
const b = join(temp, 'bravo');
const log = join(temp, 'upstream.jsonl');
const clients = new Set();
const sockets = [];
let daemon;
async function start(webRoot, port = 0) {
  daemon = await startServer({
    mode: 'daemon', host: '127.0.0.1', port, stateRoot, webRoot,
    manager: { watch: false, initialDir: undefined, extraDirs: [] },
  });
}
async function connect(transport, name) {
  const client = new Client({ name, version: '1.0' }, { capabilities });
  clients.add(client);
  await client.connect(transport, { timeout: 10000 });
  const caps = client.getServerCapabilities();
  assert.ok(caps.resources && caps.tools && caps.prompts);
  return client;
}
function http(id) {
  const url = new URL('/mcp', daemon.url);
  if (id) url.searchParams.set('project_id', id);
  return connect(new StreamableHTTPClientTransport(url), 'http-app');
}
function stdio() {
  // Observe the proxy's actual upstream handshake. Drop exactly one response *after*
  // commit, so even an otherwise successful automatic replay is detectable.
  const probe = `
    import { appendFileSync } from 'node:fs';
    const upstream = globalThis.fetch;
    let dropped = false;
    globalThis.fetch = async (url, opts) => {
      const msg = opts?.body && JSON.parse(opts.body);
      if (msg?.method === 'initialize') appendFileSync(process.env.PROBE, JSON.stringify(msg.params.capabilities) + '\\n');
      const op = msg?.params?.arguments?.op;
      if (op === 'rpc-invalid' || op === 'rpc-timeout') {
        const code = op === 'rpc-invalid' ? -32602 : -32001;
        return Response.json({ jsonrpc: '2.0', id: msg.id, error: { code, message: op, data: { op } } });
      }
      if (op === 'lost-read') return new Response('Session gone', { status: 404 });
      const response = await upstream(url, opts);
      if (!dropped && msg?.params?.arguments?.body?.instruction === 'drop-after-commit') {
        dropped = true;
        await response.text();
        throw new TypeError('Simulated lost response');
      }
      return response;
    };`;
  return connect(new StdioClientTransport({
    command: process.execPath, cwd: b,
    args: ['--import', 'data:text/javascript,' + encodeURIComponent(probe), join(root, 'cli/bin/glasspipe.mjs'), 'mcp', '--port', String(daemon.port)],
    env: { HOME: temp, PIPELINE_STATE_DIR: stateRoot, PROBE: log },
  }), 'stdio-app');
}
async function resources(client, built) {
  const meta = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } };
  const listed = (await client.listResources()).resources.find((item) => item.uri === uri);
  assert.equal(listed.name, 'glasspipe-viewer');
  assert.deepEqual((await client.listResourceTemplates()).resourceTemplates, []);
  const { contents } = await client.readResource({ uri });
  assert.equal(contents.length, 1);
  for (const resource of [listed, contents[0]]) {
    assert.equal(resource.mimeType, mimeType);
    assert.equal(resource.uri, uri);
    assert.deepEqual(resource._meta, meta);
  }
  if (built) assert.ok(contents[0].text === html);
  else {
    assert.match(contents[0].text, /^<!doctype html>.*Glasspipe.*<\/html>$/i);
    assert.ok(contents[0].text.length < 1024);
  }
}
const call = (client, name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 12000 });
async function show(client, args, expected) {
  const result = await call(client, 'show_glasspipe', args);
  const text = result.content[0].text;
  if (expected) {
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(text).code, expected);
    return;
  }
  assert.ok(!result.isError, text);
  const { snapshot, ...focus } = result._meta.glasspipe;
  const { board_count, run_count, review_count, is_demo, ...fields } = result.structuredContent;
  assert.deepEqual(fields, focus);
  assert.equal(focus.project_id, snapshot.project_id);
  assert.equal(focus.project_name, snapshot.project_name);
  assert.equal(focus.url, `${daemon.url}/?project=${encodeURIComponent(snapshot.project_id)}`);
  assert.ok(text.includes(focus.url) && text.includes(focus.project_name) && text.length < 512);
  assert.ok(!text.includes('NODE_PRIVATE') && JSON.stringify(result.structuredContent).length < 512);
  assert.equal(board_count, Object.keys(snapshot.boards).length);
  assert.equal(run_count, snapshot.runs.length);
  assert.equal(review_count, snapshot.requests.filter((r) => r.state === 'review').length);
  assert.equal(is_demo, snapshot.is_demo);
  assert.ok(text.includes(`${review_count} 条待确认`));
  assert.ok(text.includes(`${snapshot.runs.filter((r) => r.status === 'running').length} 项运行中`));
  if (snapshot.boards.live?.title === 'Architecture') assert.ok(text.includes('Architecture'));
  return result._meta.glasspipe;
}
async function bridge(client, write, args, status, code) {
  const result = await call(client, write ? 'glasspipe_app_mutate' : 'glasspipe_app_read', args);
  const payload = result.structuredContent;
  assert.ok(payload, result.content[0].text.slice(0, 300));
  assert.deepEqual(JSON.parse(result.content[0].text), payload);
  if (status) {
    assert.equal(result.isError, true, args.op);
    assert.equal(payload.ok, false);
    assert.equal(payload.status, status);
    assert.equal(payload.error.code, code);
    assert.equal(payload.error.retryable, false);
    assert.ok(payload.error.error);
    if (args.body && Buffer.byteLength(JSON.stringify(args.body)) > 65536) assert.match(payload.error.error, /64 KB/);
  } else {
    assert.ok(!result.isError && payload.ok, result.content[0].text.slice(0, 300));
    assert.equal(payload.project_id, args.project_id);
    assert.equal(payload.data.project_id, args.project_id);
    return payload.data;
  }
}
async function subscribe(id) {
  const socket = new WebSocket(`${daemon.url.replace('http:', 'ws:')}/ws?project_id=${encodeURIComponent(id)}`);
  sockets.push(socket);
  const frames = [];
  socket.on('message', (data) => frames.push(JSON.parse(data)));
  async function expect(type, match) {
    for (let i = 0; i < 150; i++) {
      const frame = frames.find((f) => f.type === type && match(f));
      if (frame) {
        assert.equal(frame.project_id, id);
        frames.length = 0;
        return;
      }
      await sleep(20);
    }
    assert.fail(`Missing WS ${type}`);
  }
  await expect('snapshot', () => true);
  return expect;
}

const newRequest = { board_id: 'live', node_id: 'api', scope_label: 'api', instruction: 'change API' };
async function exercise(client, label) {
  await resources(client, true);
  const { tools } = await client.listTools();
  const tool = (name) => tools.find((t) => t.name === name);
  assert.deepEqual(tool('show_glasspipe')._meta, {
    ui: { resourceUri: uri, visibility: ['model', 'app'] }, 'ui/resourceUri': uri,
  });
  for (const [name, hint] of [['glasspipe_app_read', true], ['glasspipe_app_mutate', false]]) {
    assert.deepEqual(tool(name)._meta, { ui: { visibility: ['app'] } });
    assert.equal(tool(name).annotations.readOnlyHint, hint);
    assert.deepEqual(tool(name).inputSchema.required, ['project_id', 'op']);
    assert.equal(tool(name).inputSchema.properties.op.enum.length, hint ? 8 : 5);
    assert.equal(tool(name).inputSchema.additionalProperties, false);
  }
  await show(client, {}, 'PROJECT_REQUIRED');
  for (const dir of ['.', join(temp, 'missing'), join(a, 'index.ts')]) await show(client, { project_dir: dir }, 'INVALID_SELECTOR');
  for (const dir of ['/', stateRoot]) await show(client, { project_dir: dir }, 'ACCESS_DENIED');
  const { project_id } = await show(client, { project_dir: a });
  const other = (await show(client, { project_dir: b })).project_id;
  assert.notEqual(project_id, other);
  await show(client, { project_id, project_dir: b }, 'PROJECT_MISMATCH');
  const pinned = await http(project_id);
  assert.equal((await show(pinned, {})).project_id, project_id);
  await show(pinned, { project_id: other }, 'PROJECT_MISMATCH');
  await show(pinned, { project_dir: b }, 'PROJECT_MISMATCH');
  for (const write of [true, false]) {
    await bridge(pinned, write, { project_id: other, op: write ? 'rescan' : 'boards' }, 409, 'PROJECT_MISMATCH');
  }
  const edit = await call(client, 'upsert_nodes', {
    project_id, board_id: 'live', title: 'Architecture', nodes: [{ id: 'api', title: 'NODE_PRIVATE', module_path: 'index.ts' }],
  });
  assert.ok(!edit.isError, edit.content[0].text);
  const focus = { project_id, view: 'architecture', board_id: 'live', node_id: 'api' };
  const shown = await show(client, focus);
  for (const [key, value] of Object.entries(focus)) assert.equal(shown[key], value);
  assert.equal(shown.snapshot.boards.live.nodes[0].title, 'NODE_PRIVATE');
  assert.equal((await show(client, { project_id: 'demo', view: 'journey' })).snapshot.is_demo, true);
  const get = (op, args, ...err) => bridge(client, false, { project_id, op, args }, ...err);
  const put = (op, args, body, ...err) => bridge(client, true, { project_id, op, args, body }, ...err);
  assert.equal((await get('boards')).project_dir, a);
  assert.match((await get('file', { path: 'index.ts', around_line: 1 })).content, /ALPHA/);
  assert.match((await get('diff', { path: 'index.ts' })).diff, /ALPHA/);
  assert.ok((await get('search', { q: 'NODE_PRIVATE', limit: 3 })).hits.length);
  assert.ok('activity' in await get('activity'));
  assert.deepEqual((await get('requests')).requests, []);
  const started = await fetch(`${daemon.url}/api/runs?project_id=${project_id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ harness: 'fixture', title: label }),
  });
  assert.equal(started.status, 201);
  const { run } = await started.json();
  const runArgs = { run_id: run.id };
  assert.equal((await get('runs')).runs[0].id, run.id);
  assert.equal((await get('run', runArgs)).run.title, label);
  assert.equal((await show(client, { project_id, view: 'runs' })).snapshot.runs.length, 1);
  for (const op of ['file', 'diff']) {
    for (const path of ['.env', '.env.local', '.envbackup', 'foo.pem', 'foo.key', '../bravo/index.ts', 'escape', 'alias']) {
      await get(op, { path }, 403, 'ACCESS_DENIED');
    }
  }
  await get('boards', { project_id: other }, 400, 'INVALID_INPUT');
  await get('deleteRun', runArgs, 400, 'INVALID_INPUT');
  for (const args of [
    { op: 'startRun' }, { op: 'rescan', args: null }, { op: 'constructor' }, { op: 'rescan', url: '/api/projects' },
    { op: 'createRequest', args: { project_id: other }, body: newRequest },
    { op: 'createRequest', body: { ...newRequest, project_id: other } },
    { op: 'createRequest', body: { ...newRequest, instruction: '大'.repeat(22000) } },
    { op: 'deleteRun', args: { run_id: 1 } }, { op: 'deleteRequest' },
  ]) await bridge(client, true, { project_id, ...args }, 400, 'INVALID_INPUT');
  for (const args of [{ op: 'rescan' }, { op: 'createRequest', body: newRequest }, { op: 'deleteRun', args: runArgs }]) {
    await bridge(client, true, { project_id: 'demo', ...args }, 403, 'DEMO_READ_ONLY');
  }
  await put('deleteRun', { run_id: 'session-local' }, undefined, 400, 'INVALID_INPUT');
  const ws = await subscribe(project_id);
  const { request } = await put('createRequest', {}, newRequest);
  const reqArgs = { request_id: request.id };
  await ws('requests_updated', (f) => f.requests[0]?.id === request.id);
  const patch = { instruction: 'changed', expected_revision: request.revision };
  const changed = await put('updateRequest', reqArgs, patch);
  assert.equal(changed.request.revision, request.revision + 1);
  await ws('requests_updated', (f) => f.requests[0]?.instruction === patch.instruction);
  await put('updateRequest', reqArgs, patch, 409, 'REQUEST_REVISION_CONFLICT');
  assert.ok(!(await call(client, 'claim_request', { project_id, ...reqArgs })).isError);
  assert.ok(!(await call(client, 'complete_request', { project_id, ...reqArgs, summary: 'ready' })).isError);
  const review = (await show(client, focus)).snapshot.requests[0];
  assert.equal(review.state, 'review');
  await put('updateRequest', reqArgs, { state: 'done', expected_revision: review.revision });
  await ws('requests_updated', (f) => f.requests[0]?.state === 'done');
  assert.deepEqual((await bridge(client, false, { project_id: other, op: 'requests' })).requests, []);
  assert.equal((await put('deleteRequest', reqArgs)).deleted, true);
  await ws('requests_updated', (f) => f.requests.length === 0);
  const { seq } = await put('rescan');
  await ws('snapshot', (f) => f.seq === seq);
  assert.equal((await put('deleteRun', runArgs)).deleted, true);
  await ws('runs_updated', (f) => f.runs.length === 0);
  await get('run', runArgs, 404, 'NOT_FOUND');
  console.log(`PASS ${label}: resource, tools, isolation, 8 reads, sandbox, 5 writes, revision, WS`);
  return project_id;
}

// Exercise the real packer with raw closing tags and JS replacement metacharacters.
function checkEscaping() {
  const script = join(temp, 'scripts/build-mcp-app.mjs');
  const web = join(temp, 'web/dist');
  mkdirSync(join(temp, 'scripts'));
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(script, read(join(root, 'scripts/build-mcp-app.mjs')));
  writeFileSync(join(web, 'index.html'), '<head><link rel="stylesheet" href="/assets/a.css"><script src="/assets/a.js"></script></head>');
  writeFileSync(join(web, 'pipeline.svg'), '<svg/>');
  writeFileSync(join(web, 'assets/a.css'), 'a:after { content: "</Style>" }');
  const literal = '$&</Script><!--<script><!--';
  writeFileSync(join(web, 'assets/a.js'), `const s = "${literal}";`);
  execFileSync(process.execPath, [script]);
  const result = read(join(temp, 'server/dist/mcp-app/viewer.html'));
  assert.ok(result.includes('<\\/Style>') && result.includes('$&<\\/Script>'));
  assert.ok(!result.includes('<!--'));
  const module = result.match(/<script type="module">([\s\S]*?)<\/script>/i)[1];
  assert.equal(Function(`"use strict"; ${module} return s;`)(), literal);
}

try {
  checkEscaping();
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(join(a, 'index.ts'), 'export const ALPHA = 1;\n');
  writeFileSync(join(b, 'index.ts'), 'export const BRAVO = 2;\n');
  writeFileSync(join(a, '.env'), 'fixture');
  symlinkSync(join(b, 'index.ts'), join(a, 'escape'));
  symlinkSync('.env', join(a, 'alias'));
  execFileSync('git', ['init', '-q', a]);
  await start(null);
  const first = await http();
  const proxy = await stdio();
  await resources(first, false);
  await resources(proxy, false);
  await first.close();
  await daemon.close();
  await start(join(root, 'cli/dist/web'), daemon.port);
  await resources(proxy, true);
  const handshakes = read(log).trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(handshakes.length >= 2);
  for (const hello of handshakes) assert.deepEqual(hello.extensions, capabilities.extensions);
  console.log('PASS HTTP + stdio fallback, daemon restart, resource reconnect and UI capability forwarding');
  await exercise(await http(), 'HTTP');
  const project_id = await exercise(proxy, 'stdio');
  await bridge(proxy, true, {
    project_id, op: 'createRequest', body: { ...newRequest, instruction: 'drop-after-commit' },
  }, 503, 'DAEMON_UNAVAILABLE');
  const { requests } = await bridge(proxy, false, { project_id, op: 'requests' });
  assert.deepEqual(requests.map((r) => r.instruction), ['drop-after-commit']);
  console.log('PASS lost mutation response: exactly one commit, no replay');
  for (const name of ['glasspipe_app_read', 'glasspipe_app_mutate']) {
    for (const [op, code] of [['rpc-invalid', -32602], ['rpc-timeout', -32001]]) {
      await assert.rejects(call(proxy, name, { project_id, op }), (e) =>
        e.code === code && e.message.includes(op) && e.data?.op === op);
    }
  }
  await proxy.listTools();
  const lostRead = await call(proxy, 'glasspipe_app_read', { project_id, op: 'lost-read' });
  assert.equal(lostRead.isError, true);
  assert.equal(lostRead.structuredContent.status, 503);
  assert.equal(lostRead.structuredContent.error.code, 'DAEMON_UNAVAILABLE');
  assert.equal(lostRead.structuredContent.error.retryable, true);
  console.log('PASS stdio preserves RPC errors and maps lost reads to retryable 503');
} finally {
  for (const socket of sockets) socket.terminate();
  await Promise.allSettled([...clients].map((c) => c.close()));
  await daemon?.close();
  const untouched = [a, b].every((repo) => !existsSync(join(repo, '.pipeline')));
  rmSync(temp, { recursive: true, force: true });
  assert.ok(untouched, 'Observed repository has .pipeline');
}
console.log('PASS no .pipeline in observed projects');
