#!/usr/bin/env node
// V1.6 acceptance against the release tree. No host configuration or running
// service is used; even the installed hook commands run with a fixture HOME.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from '../cli/dist/server/server.js';
import { BoardStore, StoreError } from '../cli/dist/server/store.js';

const load = createRequire(new URL('../cli/package.json', import.meta.url));
const { Client } = load('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = load('@modelcontextprotocol/sdk/client/streamableHttp.js');
const WS = load('ws');
const bin = fileURLToPath(new URL('../cli/bin/glasspipe.mjs', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'gp16-')));
const home = join(tmp, 'home'),
  state = join(tmp, 'state'),
  repo = join(tmp, 'project 甲');
const sub = join(repo, 'src'),
  nested = join(repo, 'nested'),
  link = join(tmp, 'alias');
const codex = join(home, 'custom codex');
const env = {
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: codex,
  PIPELINE_STATE_DIR: state,
  PATH: join(home, 'bin'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
};
const read = (p) => fs.readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));
const sha = (s) => createHash('sha256').update(s).digest('hex');
function write(path, data) {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, data, { mode: 0o600 });
}
function tree(path) {
  return Object.fromEntries(
    fs
      .readdirSync(path, { recursive: true })
      .sort()
      .map((name) => {
        const file = join(path, name),
          st = fs.lstatSync(file, { bigint: true });
        return [name, `${st.mode}:${st.mtimeNs}:${st.isFile() ? sha(fs.readFileSync(file)) : ''}`];
      }),
  );
}
let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  console.log('  PASS', label);
  checks++;
}
async function cli(args, { code = 0, stdin = '', cwd = repo, extra = {}, command } = {}) {
  const child = spawn(command ?? process.execPath, command ? [] : [bin, ...args], {
    cwd,
    env: { ...env, ...extra },
    shell: !!command,
    stdio: 'pipe',
    timeout: 5000,
  });
  const done = once(child, 'close');
  let out = '',
    err = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (err += b));
  child.stdin.on('error', () => {});
  if (stdin !== null) child.stdin.end(stdin);
  else child.stdin.write('{'); // no EOF: the hook must time out on its own
  const [exit, signal] = await done;
  assert.equal(exit, code, `${args.join(' ')}: ${exit ?? signal} ${err} ${out.slice(-500)}`);
  assert.equal(err, '');
  assert.equal(out.trim().split('\n').length, 1);
  return JSON.parse(out);
}
const hook = (client, event, data = {}, opts) =>
  cli(['hook', client, event], { stdin: JSON.stringify(data), ...opts });
const empty = (x) => Object.keys(x).length === 0;
const setup = (args = [], code = 0, extra = {}) =>
  cli(['setup', '--json', '--yes', ...args], { code, extra });
const undo = (result, code = 0) => setup(['--undo', result.receiptPath], code);
const doctor = (...args) => cli(['doctor', '--json', ...args]);
const drift = (code, ...args) => cli(['drift', '--json', ...args], { code });
const commands = {};

async function installation() {
  const paths = {
    claude: join(home, '.claude/settings.json'),
    codex: join(codex, 'hooks.json'),
    agy: join(home, '.gemini/config/hooks.json'),
  };
  const thirdParty = { hooks: [{ type: 'command', command: '~/bin/notify-glasspipe-done.sh Botmux --keep-secret' }] };
  const originals = {
    claude: `{\r\n // keep me 🐚\r\n "theme":"私有", "hooks":{"Stop":[${JSON.stringify(thirdParty)},], "UserPromptSubmit":[${JSON.stringify(thirdParty)}],"Other":[]},\r\n}\r\n`,
    codex: JSON.stringify({ hooks: { Stop: [thirdParty] } }),
    agy: JSON.stringify({
      botmux: { Stop: [{ type: 'command', command: 'keep' }] },
      'feishu-mirror': { PreToolUse: [] },
    }),
  };
  for (const [name, path] of Object.entries(paths)) write(path, originals[name]);
  write(join(home, '.cursor/mcp.json'), '{}');
  const unchanged = () => Object.entries(paths).every(([name, p]) => read(p) === originals[name]);
  const first = await doctor();
  check(
    'doctor stopped + missing clients, no daemon launch',
    first.daemon.status === 'stopped' && first.daemon.port === null &&
      !first.project.registered &&
      first.clients.length === 4 &&
      first.clients.every((c) => c.skill === 'missing') &&
      first.next_steps.length,
  );
  const before = tree(home);
  await setup(['--dry-run']);
  assert.deepEqual(tree(home), before);
  const custom = await setup(['--client', 'claude'], 6, { CLAUDE_CONFIG_DIR: join(home, 'custom') });
  check(
    'custom CLAUDE_CONFIG_DIR conflicts on both MCP and hooks without writing',
    ['mcp', 'hooks'].every((kind) => custom.clients[0].actions.some((a) =>
      a.kind === kind && a.status === 'conflict' && a.reason.includes('CLAUDE_CONFIG_DIR'))),
  );
  assert.deepEqual(tree(home), before);
  const legacy = await setup(['--no-hooks']);
  check(
    '--no-hooks keeps all hooks untouched',
    unchanged() && legacy.clients.every((c) => c.actions.length === 2),
  );
  await undo(legacy);
  const result = await setup();
  const receipt = json(result.receiptPath);
  const ready = await doctor();
  const note = ready.clients.find((c) => c.client === 'codex').hooks_note;
  check(
    'Codex hooks remain ok with trust review guidance in setup and doctor only when installed',
    /启动 Codex.*批准 glasspipe.*Stop \/ UserPromptSubmit/.test(note) &&
      ready.next_steps.includes(note) && result.summary.includes(note) && !legacy.summary.includes(note) &&
      ready.clients.filter((c) => c.hooks_note).length === 1 && !first.clients.some((c) => c.hooks_note),
  );
  check(
    'formatted hook insertions preserve JSONC comments, CRLF and user hooks mentioning glasspipe',
    read(paths.claude).includes('// keep me 🐚') && !/(?<!\r)\n/.test(read(paths.claude)) &&
      read(paths.claude).includes('\r\n   {\r\n    "hooks": [') &&
      read(paths.agy).startsWith('{\n  "glasspipe": {\n    "Stop": [') &&
      read(paths.codex).includes('notify-glasspipe-done.sh'),
  );
  check(
    'receipt private, three hooks, hashes only',
    receipt.schema === 1 &&
      (fs.statSync(result.receiptPath).mode & 0o777) === 0o600 &&
      receipt.entries.filter((e) => e.kind === 'hooks' && e.inverseHash === e.beforeHash).length === 3 &&
      !/Botmux|secret|feishu-mirror|keep me|glasspipe\.mjs/.test(read(result.receiptPath)),
  );
  check(
    'Cursor gets MCP + shared Skill only',
    result.clients.find((c) => c.client === 'cursor').actions.length === 2,
  );
  for (const [client, path] of Object.entries(paths)) {
    const file = JSON.parse(
      read(path)
        .replace('// keep me 🐚', '')
        .replace(/,(\s*[\]}])/g, '$1'),
    );
    if (client === 'agy') {
      const { glasspipe, ...rest } = file;
      assert.deepEqual(rest, JSON.parse(originals.agy));
      commands[client] = [glasspipe.Stop[0].command, glasspipe.PreInvocation[0].command];
    } else {
      const { Stop, UserPromptSubmit } = file.hooks;
      assert.deepEqual(Stop[1], thirdParty);
      if (client === 'claude') assert.deepEqual(UserPromptSubmit[1], thirdParty);
      commands[client] = [Stop[0].hooks[0].command, UserPromptSubmit[0].hooks[0].command];
    }
    check(
      `${client} commands and unrelated config preserved`,
      commands[client].every(
        (cmd, i) => cmd.includes(bin) && cmd.endsWith(` hook ${client} ${i ? 'prompt' : 'stop'}`),
      ),
    );
  }
  const applied = tree(home);
  const second = await setup();
  assert.deepEqual(tree(home), applied);
  check(
    'repeat setup noop, bytes and mtimes stable',
    !second.receiptPath && second.clients.every((c) => c.actions.every((a) => a.status === 'noop')),
  );
  for (const [client, path] of Object.entries(paths)) {
    const installed = read(path),
      changed = installed.replace(commands[client][0], `old-glasspipe hook ${client} stop`);
    write(path, changed);
    const conflict = await setup([], 6);
    check(
      `${client} conflict not overwritten`,
      read(path) === changed &&
        conflict.clients.find((c) => c.client === client).status === 'conflict' &&
        (await doctor()).clients.find((c) => c.client === client).hooks === 'conflict',
    );
    write(path, installed);
  }
  const changed = read(paths.claude) + ' ';
  write(paths.claude, changed);
  const skipped = await undo(result, 6);
  const hint = skipped.clients.find((c) => c.client === 'claude').actions.find((a) => a.kind === 'hooks');
  check(
    'skipped undo names only Glasspipe events and commands for manual review',
    hint.status === 'skipped' && ['hooks.Stop', 'hooks.UserPromptSubmit', 'hook claude stop', 'hook claude prompt']
      .every((part) => hint.reason.includes(part)) && !hint.reason.includes('Botmux'),
  );
  check(
    'undo skips user edits; restores other files',
    read(paths.claude) === changed &&
      read(paths.codex) === originals.codex &&
      read(paths.agy) === originals.agy,
  );
  write(paths.claude, changed.slice(0, -1));
  await undo(result);
  check('undo restores multiple JSONC spans byte-for-byte', unchanged());
  const partial = { hooks: { Stop: [{ hooks: [{ type: 'command', command: commands.codex[0] }] }] } };
  write(paths.codex, JSON.stringify(partial));
  const supplemented = await setup(['--client', 'codex']);
  const journal = json(supplemented.receiptPath);
  const item = journal.entries.find((e) => e.kind === 'hooks');
  item.inverseHash = '0'.repeat(64);
  write(supplemented.receiptPath, JSON.stringify(journal));
  await undo(supplemented, 6);
  check(
    'invalid inverse hash refuses undo, no duplicate Stop',
    json(paths.codex).hooks.Stop.length === 1 && !!json(paths.codex).hooks.UserPromptSubmit,
  );
  const retry = json(supplemented.receiptPath);
  retry.entries.find((e) => e.kind === 'hooks').inverseHash = item.beforeHash;
  write(supplemented.receiptPath, JSON.stringify(retry));
  await undo(supplemented);
  check('undo preserves exact pre-existing Glasspipe entry', read(paths.codex) === JSON.stringify(partial));
  fs.unlinkSync(paths.codex);
  const created = await setup(['--client', 'codex']);
  check('new Codex hooks group is readable', read(paths.codex).startsWith('{\n  "hooks": {\n    "Stop": ['));
  // A schema-1 receipt from the old compact formatter must still be reversible.
  const compact = JSON.stringify(json(paths.codex)) + '\n';
  const old = json(created.receiptPath);
  const oldHooks = old.entries.find((e) => e.kind === 'hooks');
  oldHooks.spans = [{ at: 1, length: compact.length - 3 }];
  oldHooks.afterHash = sha(compact);
  write(paths.codex, compact);
  write(created.receiptPath, JSON.stringify(old));
  await undo(created);
  check('undo removes newly created hook file from compact schema-1 receipt', !fs.existsSync(paths.codex));
  write(paths.codex, originals.codex);
  const fake = join(env.PATH, 'claude');
  write(fake, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(fake, 0o700);
  const failed = await setup(['--client', 'codex,claude'], 6);
  check(
    'failed native install rolls back prior hook edits',
    failed.clients[0].actions.some((a) => a.kind === 'hooks' && a.status === 'rolled_back') && unchanged(),
  );
  fs.unlinkSync(fake);
  const registry = join(state, 'projects.json');
  const registered = (id) => JSON.stringify({ schema: 2, projects: [{ project_id: id, project_dir: repo }] });
  write(registry, registered('a:b'));
  const colon = await setup(['--client', 'claude'], 0, { CLAUDE_CONFIG_DIR: join(home, '.claude') });
  check('colon ID accepted and default CLAUDE_CONFIG_DIR installs', !!colon.receiptPath);
  await undo(colon);
  if (process.platform !== 'win32') {
    const fixture = join(state, 'projects', 'a:b');
    write(join(fixture, 'boards.json'), JSON.stringify({ boards: { live: {} } }));
    write(join(fixture, 'requests.json'), JSON.stringify({ requests: [{
      id: 'REQ-01', board_id: 'live', node_title: 'A', scope_label: 'B', state: 'open', instruction: 'C',
    }] }));
    check('colon ID uses portable hook state filename',
      !!(await hook('codex', 'prompt')).hookSpecificOutput &&
      fs.existsSync(join(state, 'hook-state', `~${sha('a:b')}.json`)) &&
      !fs.existsSync(join(state, 'hook-state', 'a:b.json')));
  }
  for (const invalid of ['{bad-secret', registered('bad/id')]) {
    const applied = await setup(['--client', 'claude']);
    write(registry, invalid);
    const snapshot = tree(home);
    const refused = await setup(['--client', 'codex'], 6);
    assert.deepEqual(tree(home), snapshot);
    const restored = await undo(applied);
    check('registry errors block installation but not exact undo: ' + (invalid[1] === 'b' ? 'syntax' : 'row'),
      refused.summary.includes(registry) && refused.summary.includes('解析失败') &&
      !refused.summary.includes('bad-secret') && restored.summary.includes('警告') &&
      restored.summary.includes(registry) && read(registry) === invalid && unchanged());
    write(registry, registered('a:b'));
  }
  fs.unlinkSync(registry);
  await setup();
}

const cleanup = [];
async function connect(base, id) {
  const client = new Client({ name: 'fixture16', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL('/mcp' + (id ? `?project_id=${id}` : ''), base),
  );
  await client.connect(transport);
  cleanup.push(async () => {
    try {
      await transport.terminateSession();
    } finally {
      await client.close();
    }
  });
  return async (name, args, error) => {
    const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
    const text = reply.content[0].text;
    if (error) {
      assert.ok(reply.isError && text.includes(error), text);
      return;
    }
    assert.ok(!reply.isError, text);
    return JSON.parse(text);
  };
}

async function storeChecks() {
  const target = { projectDir: repo, projectName: 'test', dataFile: join(state, 'unit.json') };
  const demo = new BoardStore(target, { memoryBoards: {} });
  await assert.rejects(demo.deleteBoard('live'), { code: 'DEMO_READ_ONLY', status: 403 });
  const store = new BoardStore(target);
  await store.init();
  await store.mutate('live', (boards) => {
    boards.live = { board_id: 'live', title: 'Live', nodes: [], edges: [] };
  });
  await store.mutate('child', (boards) => {
    boards.child = { board_id: 'child', title: 'Child', nodes: [], edges: [],
      parent_board_id: 'live', parent_node_id: 'from' };
  });
  const before = store.snapshot(),
    rev = store.revision;
  await assert.rejects(store.deleteBoard('constructor'), StoreError);
  fs.renameSync(target.dataFile, target.dataFile + '.saved');
  fs.mkdirSync(target.dataFile);
  await assert.rejects(store.deleteBoard('live'));
  assert.deepEqual(store.snapshot(), before);
  assert.equal(store.revision, rev);
  fs.rmdirSync(target.dataFile);
  fs.renameSync(target.dataFile + '.saved', target.dataFile);
  await store.deleteBoard('live');
  const child = json(target.dataFile).boards.child;
  check('delete clears parent board/node together on disk and in memory in one revision',
    store.revision === rev + 1 && child.parent_board_id === null && child.parent_node_id === null &&
    store.snapshot().boards.child.parent_board_id === null);
  await store.deleteBoard('child');
  check(
    'demo/unknown/failed delete safe, last board deletion atomic',
    store.revision === rev + 2 && empty(json(target.dataFile).boards),
  );
}

async function concurrentRefresh(manager, id, readFresh) {
  // Hold the first computation until all six HTTP handlers are waiting for it.
  const { refresh, refreshBoards } = manager;
  let computations = 0, arrivals = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  manager.refresh = async function (ctx, force) {
    if (ctx.id === id && force) {
      computations++;
      await gate;
    }
    return refresh.call(this, ctx, force);
  };
  manager.refreshBoards = function (ctx) {
    if (ctx.id === id && ++arrivals === 6) release();
    return refreshBoards.call(this, ctx);
  };
  try {
    const batch = await Promise.all(Array.from({ length: 6 }, readFresh));
    check(
      'concurrent refresh=1 requests share one computation and watermark',
      computations === 1 && batch.every((snap) => snap.seq === batch[0].seq),
    );
    await readFresh();
    check('subsequent refresh=1 does not reuse a settled result', computations === 2);
  } finally {
    release();
    manager.refresh = refresh;
    manager.refreshBoards = refreshBoards;
  }
}

async function live(server) {
  const base = server.url;
  async function api(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    assert.ok(response.ok, path);
    return response.json();
  }
  const resolve = async (project_dir) => (await api('/api/projects/resolve', { project_dir })).project_id;
  const id = await resolve(repo),
    other = await resolve(nested);
  const stateFile = join(state, 'hook-state', `${id}.json`);
  const boardsFile = join(state, 'projects', id, 'boards.json');
  const boards = `/api/boards?project_id=${id}`;
  const requests = `/api/requests?project_id=${id}`;
  const port = ['--port', String(server.port)];
  const shared = await connect(base),
    pinned = await connect(base, id);
  const child = { board_id: 'old', nodes: [{ id: 'a', title: 'old', module_path: 'gone.ts' }] };
  const main = {
    board_id: 'live',
    nodes: [
      { id: 'app', title: '应用', module_path: 'src/app.ts', child_board_id: 'old' },
      { id: 'planned', title: '未来', planned: true, child_board_id: 'old' },
      { id: 'free', title: '二进制', anchors: [{ path: 'src/fixture.bin', symbol: 'test' }] },
    ],
  };
  await pinned('upsert_nodes', main);
  await pinned('upsert_nodes', child);
  await shared('delete_board', { board_id: 'old' }, 'PROJECT_REQUIRED');
  await shared('delete_board', { project_id: 'demo', board_id: 'old' }, 'DEMO_READ_ONLY');
  await pinned('delete_board', { project_id: other, board_id: 'old' }, 'PROJECT_MISMATCH');
  await pinned('delete_board', { board_id: 'unknown' }, 'not found');
  check('delete requires project, rejects demo/mismatch/unknown', !!json(boardsFile).boards.old);
  await drift(3, nested);
  check(
    'longest registered match: nested empty board never falls back to parent',
    empty(await hook('codex', 'stop', { cwd: nested })) && !fs.existsSync(stateFile),
  );
  await shared('upsert_nodes', { ...child, project_id: other });
  const removed = await shared('delete_board', { project_id: other, board_id: 'old' });
  check(
    'explicit deletion leaves parent project of same board ID intact',
    removed.remaining_boards === 0 && removed.project_id === other && !!json(boardsFile).boards.old,
  );
  const ws = new WS(base.replace('http', 'ws') + `/ws?project_id=${id}`);
  cleanup.push(async () => ws.terminate());
  await once(ws, 'message', { signal: AbortSignal.timeout(4000) });
  const frame = new Promise((resolve) =>
    ws.on('message', (raw) => {
      const data = JSON.parse(raw);
      if (data.type === 'board_updated' && data.event === 'delete_board') resolve(data);
    }),
  );
  await api(requests, { board_id: 'old', node_id: 'a', scope_label: '旧模块', instruction: '过期反馈' });
  const result = await pinned('delete_board', { board_id: 'old' });
  assert.deepEqual(result, {
    ok: true,
    project_id: id,
    deleted_board_id: 'old',
    cleared_links: 2,
    remaining_boards: 1,
  });
  const event = await Promise.race([frame, sleep(3000, null, { ref: false })]);
  check(
    'delete publishes scoped boards, clears links and removes freshness',
    event?.project_id === id &&
      event.board === null &&
      !event.boards.old &&
      !event.node_freshness['old:a'] &&
      json(boardsFile).boards.live.nodes.every((n) => !n.child_board_id),
  );
  const clean = await drift(0, link, ...port);
  check(
    'drift clean excludes planned and unverified',
    clean.project_id === id && clean.ok_count === 1 && clean.planned_count === 1 && !!clean.head_commit,
  );
  const wrongPort = server.port === 3100 ? '3101' : '3100';
  await drift(3, '--port', wrongPort);
  const mismatch = await doctor('--port', wrongPort);
  check('port mismatch reports the running instance and both ports without querying the wrong service',
    mismatch.daemon.status === 'running' && mismatch.daemon.port === server.port &&
    mismatch.project.ok_count === null && mismatch.next_steps.some((s) =>
      s.includes(wrongPort) && s.includes(String(server.port))));
  check('deleted board requests ignored by doctor, drift and prompt',
    clean.open_requests === 0 && mismatch.project.open_requests === 0 && empty(await hook('codex', 'prompt')));
  check(
    'clean stop records private state',
    empty(await hook('claude', 'stop')) &&
      json(stateFile).last_drift_sig === null &&
      (fs.statSync(stateFile).mode & 0o777) === 0o600,
  );
  // No watcher: only the explicit refresh can see this change.
  const app = join(sub, 'app.ts'),
    original = read(app);
  write(app, 'changed\n');
  const cached = await api(boards),
    fresh = await api(boards + '&refresh=1');
  check(
    'refresh=1 bypasses published cache, assigns new watermark',
    cached.node_freshness['live:app'].state === 'ok' &&
      fresh.node_freshness['live:app'].state === 'stale' &&
      fresh.seq > cached.seq &&
      (await api(boards)).seq === fresh.seq,
  );
  check('demo refresh stays read-only', (await api('/api/boards?project_id=demo&refresh=1')).is_demo);
  await concurrentRefresh(server.manager, id, () => api(boards + '&refresh=1'));
  for (const [client, data] of [
    ['claude', { stop_hook_active: true }],
    ['codex', { stop_hook_active: true }],
    ['agy', { continuationActive: true }],
    ['agy', { terminationReason: 'CANCELLED' }],
  ])
    check(`${client} stop guard ${JSON.stringify(data)}`, empty(await hook(client, 'stop', data)));
  const huge = JSON.stringify({ prompt: '界'.repeat(90000) });
  check(
    'mapped project: 256 KiB cap counts UTF-8 bytes before refresh',
    empty(await hook('codex', 'stop', {}, { stdin: huge })) && json(stateFile).last_drift_sig === null,
  );
  const installed = (client, i, data) =>
    cli([], { command: commands[client][i], stdin: JSON.stringify(data) });
  const stop = await installed('claude', 0, { cwd: link });
  check(
    'installed Claude Stop blocks with actionable context',
    stop.decision === 'block' &&
      [
        id,
        'live:app',
        '应用',
        '未提交',
        'check_drift',
        'upsert_nodes',
        'remove_node_ids',
        'delete_board',
      ].every((k) => stop.reason.includes(k)),
  );
  check(
    'same drift suppressed across clients',
    empty(await hook('agy', 'stop')) && empty(await hook('codex', 'stop')),
  );
  const sig = json(stateFile).last_drift_sig;
  check('deterministic drift signature', sig === sha(JSON.stringify([fresh.head_commit, [], [], ['live:app']])));
  write(app, original);
  check(
    'clean resets signature',
    empty(await hook('codex', 'stop')) && json(stateFile).last_drift_sig === null,
  );
  write(app, 'changed\n');
  check(
    'Codex blocks if drift returns',
    (await installed('codex', 0, {})).decision === 'block' && json(stateFile).last_drift_sig === sig,
  );
  const missing = Array.from({ length: 6 }, (_, i) => ({
    id: `gone-${i}`,
    title: `缺失${i}`,
    module_path: `gone-${i}.ts`,
  }));
  await pinned('upsert_nodes', { board_id: 'live', nodes: missing });
  const agy = await installed('agy', 0, { workspacePaths: [link], terminationReason: 'NO_TOOL_CALL' });
  check(
    'agy continues once with first 5 issues and reasons',
    agy.decision === 'continue' &&
      agy.reason.includes('gone-4.ts') &&
      !agy.reason.includes('gone-5') &&
      empty(await hook('agy', 'stop', {})),
  );
  const issues = await drift(1, sub, ...port);
  check(
    'drift exit 1 missing and stale details',
    issues.missing_count === 6 &&
      issues.stale_count === 1 &&
      issues.stale[0].node_id === 'app' &&
      issues.missing.every((n) => n.reason),
  );
  check('prompt no open requests', empty(await hook('codex', 'prompt')));
  const add = async (instruction) =>
    (await api(requests, { board_id: 'live', node_id: 'app', scope_label: '页面', instruction })).request;
  const r = await add('换标题\r\n第二行 "引用"\u2028结尾');
  const session = { session_id: 'private-conversation', prompt: 'hello' };
  const message = (await installed('claude', 1, session)).hookSpecificOutput;
  check(
    'Claude context contains request, scope and claim guidance',
    message.hookEventName === 'UserPromptSubmit' &&
      [id, r.id, '应用', '页面', '换标题', 'claim_request', 'request_id'].every((k) =>
        message.additionalContext.includes(k),
      ),
  );
  check(
    'prompt dedupe, stop state retained',
    empty(await hook('claude', 'prompt', session)) && empty(await hook('claude', 'stop')),
  );
  check('feedback is one quoted line, no orphan requests or trigger on bare REQ-',
    message.additionalContext.split('\n').length === 2 &&
    message.additionalContext.endsWith(JSON.stringify('换标题 第二行 "引用" 结尾')) &&
    !message.additionalContext.includes('过期反馈') &&
    empty(await hook('claude', 'prompt', { ...session, prompt: 'REQ-abc' })));
  for (const prompt of ['GlassPipe', '地图', '画板', '看板', '架构图', '标的那处', 'REQ-01'])
    check(
      `explicit prompt ${prompt}`,
      !!(await hook('claude', 'prompt', { ...session, prompt })).hookSpecificOutput,
    );
  check(
    'distinct session and client',
    !!(await hook('claude', 'prompt', { session_id: 'second' })).hookSpecificOutput &&
      !!(await installed('codex', 1, session)).hookSpecificOutput,
  );
  for (const invocationNum of [1, -1, '0', null])
    assert.deepEqual(await hook('agy', 'prompt', { invocationNum, lastUserInput: '地图' }), {});
  const input = { conversationId: 'agy', invocationNum: 0, workspacePaths: [sub] };
  check(
    'agy only first invocation, lastUserInput override',
    (await installed('agy', 1, input)).injectSteps[0].systemMessage.systemMessage.includes(r.id) &&
      empty(await hook('agy', 'prompt', input)) &&
      !!(await hook('agy', 'prompt', { ...input, lastUserInput: '画板' })).injectSteps,
  );
  await api(
    `/api/requests/${r.id}?project_id=${id}`,
    { instruction: '换颜色', expected_revision: r.revision },
    'PATCH',
  );
  check(
    'revision change redelivers once',
    (await hook('codex', 'prompt', session)).hookSpecificOutput.additionalContext.includes('换颜色') &&
      empty(await hook('codex', 'prompt', session)),
  );
  await pinned('claim_request', { request_id: r.id });
  check('claimed not injected even on mention', empty(await hook('claude', 'prompt', { prompt: '地图' })));
  for (let i = 0; i < 6; i++) await add(`需求编号${i}`);
  const batch = await hook('agy', 'prompt', { conversationId: 'new' });
  check(
    'max 5 open requests, no invocationNum needed',
    (JSON.stringify(batch).match(/需求编号/g) ?? []).length === 5 &&
      !JSON.stringify(batch).includes('换颜色'),
  );
  for (let i = 0; i < 20; i++) await hook('codex', 'prompt', { session_id: String(i) });
  await hook('codex', 'prompt', { session_id: '0' });
  await hook('codex', 'prompt', { session_id: '20' });
  check(
    'LRU 20, no request text or raw session IDs persisted',
    Object.keys(json(stateFile).prompt_sessions).length === 20 &&
      empty(await hook('codex', 'prompt', { session_id: '0' })) &&
      !!(await hook('codex', 'prompt', { session_id: '1' })).hookSpecificOutput &&
      !/需求编号|private-conversation/.test(read(stateFile)),
  );
  const report = await doctor(link, ...port);
  check(
    'doctor running, session, detected MCP/Skill/hooks, drift and open requests',
    report.daemon.status === 'running' &&
      report.daemon.port === server.port &&
      report.daemon.version &&
      report.daemon.mcp_sessions >= 2 &&
      report.clients.length === 4 &&
      report.clients.every(
        (c) => c.mcp === 'ok' && c.skill === 'ok' && c.hooks === (c.client === 'cursor' ? 'n/a' : 'ok'),
      ) &&
      report.project.registered &&
      report.project.board_count === 1 &&
      report.project.stale_count === 1 &&
      report.project.missing_count === 6 &&
      report.project.open_requests === 6 &&
      report.next_steps.length,
  );
  check('drift reports open count', (await drift(1)).open_requests === 6);
  const guard = await setup(['--client', 'codex'], 6, { CODEX_HOME: join(nested, 'config') });
  check(
    'setup refuses registered repository destination',
    guard.clients[0].status === 'conflict' && !fs.existsSync(join(nested, 'config')),
  );
  // Force a real request timeout, keeping the control socket responsive.
  const refresh = server.manager.refresh;
  const started = Date.now();
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  server.manager.refresh = async (...args) => {
    await blocked;
    return refresh.apply(server.manager, args);
  };
  try {
    const response = await hook('codex', 'stop');
    const duration = Date.now() - started;
    check('slow refresh fails open within deadline', empty(response) && duration >= 1700 && duration < 3000);
  } finally {
    server.manager.refresh = refresh;
    release();
  }
  write(app, original);
  return id;
}

async function main() {
  const app = join(sub, 'app.ts');
  write(app, 'export const a = 1;\n');
  write(join(sub, 'fixture.bin'), Buffer.alloc(32));
  fs.mkdirSync(nested);
  fs.mkdirSync(home);
  fs.symlinkSync(sub, link, 'dir');
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    ['-c', 'user.name=GP', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial'],
  ])
    execFileSync('git', args, { cwd: repo, env: { ...env, PATH: process.env.PATH } });
  const before = tree(repo);
  for (const stdin of ['{', 'null', '[]', JSON.stringify({ prompt: 'x'.repeat(262144) }), null]) {
    const start = Date.now();
    assert.deepEqual(await hook('codex', 'stop', {}, { stdin }), {});
    assert.ok(Date.now() - start < 1800);
  }
  await drift(3);
  check(
    'unmapped, malformed, oversized and stalled input: exit 0, no state or daemon',
    empty(await hook('claude', 'stop')) && empty(await hook('agy', 'prompt')) && !fs.existsSync(state),
  );
  await installation();
  await storeChecks();
  // Don't inherit host project registrations or watch directories in the in-process server.
  for (const key of Object.keys(process.env))
    if (/^(PIPELINE_|GLASSPIPE_)/.test(key)) delete process.env[key];
  Object.assign(process.env, { ...env, PATH: process.env.PATH });
  const { driftSignature } = await import('../cli/dist/cli/hook.js');
  const dirty = Object.freeze(['z|file', 'a,b']);
  const missing = [{ key: 'live:x' }];
  const signature = (files) => driftSignature('HEAD', files, missing, []);
  check(
    'drift signature sorts a copy, preserves filename boundaries and separates issue types',
    signature(dirty) === signature(['a,b', 'z|file']) &&
      signature(dirty) !== signature(['a', 'b', 'z|file']) &&
      signature(dirty) !== driftSignature('HEAD', dirty, [], missing),
  );
  const server = await startServer({
    host: '127.0.0.1',
    mode: 'daemon',
    stateRoot: state,
    port: 0,
    manager: { watch: false },
  });
  let id;
  try {
    id = await live(server);
  } finally {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      await server.close();
    }
  }
  const file = join(state, 'hook-state', `${id}.json`);
  const last = read(file);
  await drift(3);
  check(
    'daemon stopped: stop fails open; doctor uses registry',
    empty(await hook('codex', 'stop')) && read(file) === last && (await doctor()).project.board_count === 1,
  );
  check(
    'prompt works offline without starting daemon',
    !!(await hook('codex', 'prompt', { session_id: 'offline' })).hookSpecificOutput &&
      !fs.existsSync(join(state, 'daemon.json')),
  );
  // Interleave a competing write just before atomic() rechecks the original file.
  const race = join(tmp, 'race.cjs');
  write(race, `
    const fs = require('node:fs');
    const sync = fs.fsyncSync;
    fs.fsyncSync = (fd) => {
      sync(fd);
      fs.fsyncSync = sync;
      fs.appendFileSync(process.env.RACE_FILE, ' ');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const saved = read(file);
  const delivered = await hook('codex', 'prompt', { session_id: 'race' }, {
    extra: { NODE_OPTIONS: `--require="${race}"`, RACE_FILE: file },
  });
  check(
    'concurrent hook-state change preserves the winning write and still delivers prompt feedback',
    delivered.hookSpecificOutput?.additionalContext.includes('REQ-') && read(file) === saved + ' ',
  );
  for (const path of [
    file,
    join(state, 'projects', id, 'requests.json'),
    join(state, 'projects', id, 'boards.json'),
    join(state, 'projects.json'),
  ]) {
    const original = read(path);
    write(path, '{invalid');
    assert.deepEqual(await hook('claude', 'prompt', { prompt: '地图' }), {});
    assert.equal(read(path), '{invalid');
    write(path, original);
  }
  fs.renameSync(join(state, 'hook-state'), join(state, 'saved'));
  fs.symlinkSync(repo, join(state, 'hook-state'), 'dir');
  check(
    'malformed state and linked hook-state fail open without writes',
    empty(await hook('agy', 'prompt', { lastUserInput: '地图' })),
  );
  const after = tree(repo);
  assert.equal(sha(read(app)), before['src/app.ts'].split(':').at(-1));
  delete before['src/app.ts'];
  delete after['src/app.ts']; // only this source fixture was edited deliberately
  assert.deepEqual(after, before);
  check('observed repo including Git metadata unchanged', !fs.existsSync(join(repo, '.pipeline')));
  console.log(`V1.6 live sync: ${checks} PASS, 0 FAIL`);
}
try {
  await main();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
