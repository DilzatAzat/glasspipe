#!/usr/bin/env node
// npm run build --prefix server && node scripts/test-git-ops.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { git as runGit, runProcess } from '../server/dist/proc.js';
import { startServer } from '../server/dist/server.js';

const WebSocket = createRequire(new URL('../server/package.json', import.meta.url))('ws');
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'glasspipe-git-')));
const root = join(temp, 'project');
const other = join(temp, 'linked');
const remote = join(temp, 'remote.git');
const plain = join(temp, 'plain');
const source = 'src/main file.ts';
const secret = 'never-serve-this-value';
const module = { board_id: 'live', node_id: 'main', title: 'Main module' };
const write = (name, data) => writeFileSync(join(root, name), data);
const read = name => readFileSync(join(root, name), 'utf8');
let server, socket, id, requests = 0;

async function git(...args) {
  const r = await runGit(root, args);
  assert.equal(r.code, 0, `${args[0]}: ${r.stderr}`);
  return r.stdout.trimEnd();
}

async function api(op, { project = id, query = {}, body, expected = 200, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const url = new URL(`/api/${op === 'tree' ? op : 'git/' + op}`, server.url);
  if (project) url.searchParams.set('project_id', project);
  for (const [k, v] of Object.entries(query)) url.searchParams.append(k, v);
  const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, expected, `${op} ${JSON.stringify(query)}: ${JSON.stringify(data).slice(0, 500)}`);
  if (project) assert.equal(data.project_id, project);
  assert.ok(!JSON.stringify(data).includes(secret), `sensitive content returned by ${op}`);
  if (expected === 200 && body) {
    assert.equal(data.ok, true);
    assert.equal(data.status.project_id, project);
    assert.equal(data.status.is_git, true);
  }
  requests++;
  return data;
}
const post = (op, body, expected = 200) => api(op, { body, expected });
const diff = (query, expected = 200) => api('diff', { query, expected });
const register = async project_dir => (await server.manager.resolve({ project_dir })).project_id;

try {
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  Object.assign(process.env, { HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(plain);
  const stderr = await runProcess(process.execPath, ['-e', 'process.stderr.write("0123456789"); process.stdout.write("ok")'], { maxBytes: 4 });
  assert.equal(stderr.stderr, '0123');
  assert.equal(stderr.stdout, 'ok');
  assert.equal(stderr.code, 0);
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Local Tester');
  await git('config', 'user.email', 'local@example.invalid');
  server = await startServer({ mode: 'daemon', host: '127.0.0.1', port: 0, stateRoot: join(temp, 'state'), webRoot: null,
    manager: { watch: false, initialDir: undefined, extraDirs: [] } });
  id = await register(root);
  const lease = await server.manager.acquire(id, 'request');
  try {
    await lease.ctx.indexing;
    for (const board_id of ['journey', 'live']) {
      await lease.ctx.store.mutate(board_id, boards => {
        const nodes = board_id === 'live' ? [{ id: 'main', title: module.title, anchors: [{ path: source }, { path: 'src' }] }]
          : [{ id: 'fallback', title: 'Journey', anchors: [{ path: source }, { path: 'notes.txt' }] }];
        if (board_id === 'live') {
          for (let n = 0; n < 6; n++) nodes.push({ id: `m${n}`, title: `Module ${n}`, anchors: [{ path: 'batch' }] });
        }
        boards[board_id] = { board_id, title: board_id, nodes, edges: [] };
      });
    }
  } finally { lease.release(); }
  socket = new WebSocket(`${server.url.replace('http:', 'ws:')}/ws?project_id=${id}`);
  const snapshots = [];
  socket.on('message', raw => { const f = JSON.parse(raw); if (f.type === 'snapshot') snapshots.push(f); });
  await once(socket, 'message');
  const before = snapshots.length;
  write(source, 'original\n');
  const initial = await api('status');
  assert.equal(initial.branch, 'main');
  assert.equal(initial.head, null);
  assert.equal(initial.untracked_count, 1);
  assert.deepEqual(initial.files[0].modules, [module]);
  assert.deepEqual((await api('log')).commits, []);
  assert.ok((await diff({ path: source })).diff.includes('+original'));
  assert.equal((await post('stage', { paths: [source] })).status.staged_count, 1);
  for (let i = 0; i < 50 && snapshots.length === before; i++) await sleep(20);
  assert.ok(snapshots.length > before && snapshots.at(-1).project_id === id);
  assert.equal((await post('unstage', { all: true })).status.untracked_count, 1);
  assert.equal(read(source), 'original\n');
  write('.env', secret);
  write('.env.local', secret);
  write('.envrc', secret);
  write('client.pem', secret);
  write('private.key', secret);
  write('.gitignore', 'ignored.txt\n');
  write('ignored.txt', 'ignored');
  const staged = await post('stage', { all: true });
  assert.equal(staged.status.staged_count, 2);
  assert.deepEqual((await git('ls-files')).split('\n'), ['.gitignore', source]);
  const first = await post('commit', { message: '  Initial commit  ' });
  assert.equal(first.subject, 'Initial commit');
  assert.equal(first.hash, await git('rev-parse', 'HEAD'));
  assert.equal(first.status.head, first.hash.slice(0, 7));
  assert.ok((await diff({ commit: first.status.head })).diff.includes('+original'));
  await post('commit', { message: 'empty index' }, 400);
  console.log('PASS unborn HEAD, safe stage-all, WS snapshot, commit and root diff');

  write(source, 'indexed\n');
  await post('stage', { paths: [source] });
  write(source, 'working\n');
  const both = await api('status');
  assert.equal(both.files[0].index + both.files[0].working, 'MM');
  assert.equal(both.staged_count, 1);
  assert.equal(both.unstaged_count, 1);
  const a = await diff({ path: source, staged: 1 });
  const b = await diff({ path: source, staged: 0 });
  assert.ok(a.staged && a.diff.includes('-original') && a.diff.includes('+indexed') && !a.diff.includes('working'));
  assert.ok(!b.staged && b.diff.includes('-indexed') && b.diff.includes('+working') && !b.diff.includes('original'));
  assert.deepEqual(b.stats, { additions: 1, deletions: 1 });
  assert.equal((await api('tree')).files.find(f => f.path === source).git_status, 'MM');
  await post('discard', { path: source, untracked: true }, 400);
  await post('discard', { path: source });
  assert.equal(read(source), 'indexed\n');
  assert.equal((await post('unstage', { paths: [source] })).status.unstaged_count, 1);
  await post('discard', { path: source });
  assert.equal(read(source), 'original\n');
  write('notes.txt', 'test');
  const notes = (await api('tree')).files.find(f => f.path === 'notes.txt');
  assert.equal(notes.git_status, '??');
  assert.equal(notes.modules[0].board_id, 'journey');
  await post('discard', { path: 'notes.txt' }, 400);
  await post('discard', { path: 'notes.txt', untracked: true });
  assert.ok(!existsSync(join(root, 'notes.txt')));
  await post('discard', { path: 'ignored.txt', untracked: true }, 400);
  console.log('PASS staged/working separation, tracked + untracked discard, module preference and fallback');

  write(source, 'second\n');
  write('new\nfile.txt', 'more\n');
  await post('stage', { all: true });
  const second = await post('commit', { message: 'Second\n\nBody' });
  const whole = await diff({ commit: second.hash });
  assert.equal(whole.commit, second.hash);
  assert.equal(whole.files_changed.length, 2);
  assert.deepEqual(whole.files_changed.find(f => f.path === source), { path: source, status: 'M', additions: 1, deletions: 1 });
  assert.ok(whole.diff.includes('+second') && whole.diff.includes('+more'));
  const single = await diff({ commit: second.hash, path: source });
  assert.ok(single.diff.includes('+second') && !single.diff.includes('+more'));
  const history = (await api('log')).commits;
  assert.deepEqual(history.map(c => c.hash), [second.hash, first.hash]);
  assert.equal(history[0].author, 'Local Tester');
  assert.ok(history[0].files.includes('new\nfile.txt'));
  assert.deepEqual(history[0].modules, [module]);
  assert.equal((await api('log', { query: { limit: 1 } })).commits.length, 1);
  for (const limit of ['0', '51', '1.1', '--all']) await api('log', { query: { limit }, expected: 400 });
  await git('mv', '--', 'new\nfile.txt', 'renamed.txt');
  assert.equal((await api('status')).files[0].orig_path, 'new\nfile.txt');
  await post('unstage', { all: true });
  await post('discard', { path: 'renamed.txt', untracked: true });
  await post('discard', { path: 'new\nfile.txt' });
  write(source, 'line\n'.repeat(500));
  assert.ok((await diff({ path: source })).truncated);
  write(source, 'x'.repeat(300000));
  const huge = await diff({ path: source });
  assert.ok(huge.truncated && Buffer.byteLength(huge.diff) <= 120 * 1024);
  await post('discard', { path: source });
  console.log('PASS commit diff, numstat, log, rename, NUL-separated paths and truncation');

  await git('branch', '--', 'topic');
  await git('worktree', 'add', '-b', 'linked', other);
  const branches = await api('branches');
  assert.equal(branches.current, 'main');
  assert.ok(branches.branches.some(b => b.name === 'topic' && b.subject === 'Second'));
  assert.ok(branches.worktrees.some(w => w.path === other && w.branch === 'linked' && !w.current));
  assert.ok(branches.worktrees.some(w => w.path === root && w.current));
  assert.equal((await post('checkout', { branch: 'topic' })).status.branch, 'topic');
  assert.equal((await post('checkout', { branch: 'main' })).status.branch, 'main');
  await git('switch', '--detach', 'HEAD');
  const detached = await api('status');
  assert.equal(detached.branch, null);
  assert.ok(detached.detached);
  await post('checkout', { branch: 'main' });
  const pushFailure = await post('push', {}, 400);
  assert.match(pushFailure.error, /fatal:|error:/i);
  await git('init', '--bare', '-b', 'main', remote);
  await git('remote', 'add', 'origin', remote);
  await git('push', '-u', 'origin', 'main');
  // Deliberately create a historical secret outside the API; no patch may disclose it.
  await git('add', '--', '.env');
  write(source, 'public change\n');
  await git('add', '--', source);
  await git('commit', '-m', 'Mixed');
  const mixed = await git('rev-parse', 'HEAD');
  const historical = await diff({ commit: mixed });
  assert.ok(historical.diff.includes('+public change'));
  assert.deepEqual(historical.files_changed.map(f => f.path), [source]);
  assert.equal((await api('status')).ahead, 1);
  assert.equal((await api('branches')).branches.find(b => b.current).ahead, 1);
  const pushed = await post('push', {});
  assert.equal(typeof pushed.output, 'string');
  assert.equal(pushed.status.ahead, 0);
  assert.equal(await git('rev-parse', 'origin/main'), mixed);
  console.log('PASS branches, linked worktrees, detached HEAD, checkout, safe history, stderr and local-only push');

  writeFileSync(join(plain, 'outside.txt'), secret);
  symlinkSync(plain, join(root, 'outside'));
  symlinkSync('.env', join(root, 'alias'));
  symlinkSync(join(plain, 'outside.txt'), join(root, 'link'));
  symlinkSync(join(temp, 'missing'), join(root, 'dangling'));
  write('notes.txt', 'should not be staged');
  for (const path of ['..', '../plain/outside.txt', '/etc/passwd', 'C:\\private', 'src/../file', '.git/config', '.env', '.env.local',
    '.envrc', 'private.key', 'client.pem', 'alias', 'link', 'outside/outside.txt', 'outside/missing', 'dangling']) {
    await diff({ path }, 403);
    await diff({ path, commit: mixed }, 403);
    await post('stage', { paths: ['notes.txt', path] }, 403);
    await post('unstage', { paths: [path] }, 403);
    await post('discard', { path, untracked: true }, 403);
  }
  assert.equal(await git('diff', '--cached', '--name-only'), '');
  assert.equal(readFileSync(join(plain, 'outside.txt'), 'utf8'), secret);
  const tree = await api('tree');
  assert.deepEqual(tree.files.map(f => f.path), ['.gitignore', 'new\nfile.txt', 'notes.txt', source]);
  assert.deepEqual(tree.files.at(-1).modules, [module]);
  assert.equal(tree.total, 4);
  assert.equal(tree.truncated, false);
  for (const branch of ['--force', '--amend', '-f', 'main --force', 'unknown', '@{-1}', 'origin/main', 'a..b']) {
    await post('checkout', { branch }, 400);
  }
  for (const body of [{ force: true }, { args: ['--force'] }, { remote: 'another' }]) await post('push', body, 400);
  for (const body of [{ message: '' }, { message: '  ' }, { message: 'x'.repeat(4001) }, { message: 'x', amend: true },
    { message: 'x', args: ['--no-verify'] }]) await post('commit', body, 400);
  for (const body of [{}, { paths: [] }, { paths: ['--force'] }, { all: 'true' }, { all: true, paths: ['.env'] }, { all: true, force: true }]) {
    await post('stage', body, 400);
  }
  await post('discard', { path: 'src', untracked: true }, 400);
  await post('discard', { path: 'notes.txt', untracked: 'yes' }, 400);
  await post('discard', { path: 'notes.txt', paths: [source] }, 400);
  await api('push', { query: { force: 1 }, body: {}, expected: 400 });
  await diff({ commit: '--force' }, 400);
  await diff({ commit: 'abc' }, 400);
  await diff({ commit: 'f'.repeat(40) }, 404);
  await diff({ path: source, staged: '2' }, 400);
  assert.equal((await diff({ path: ':(glob)**' })).has_changes, false);
  write('*.txt', 'literal\n');
  await post('stage', { paths: ['*.txt'] });
  assert.equal(await git('diff', '--cached', '--name-only'), '*.txt');
  await post('unstage', { paths: ['*.txt'] });
  await post('discard', { path: '*.txt', untracked: true });
  assert.equal(read('notes.txt'), 'should not be staged');
  console.log('PASS traversal, secret names, symlinks, literal pathspecs, input validation, flag rejection');

  mkdirSync(join(root, 'batch'));
  for (let i = 0; i < 45; i++) write(`batch/${i}`, 'content');
  const batch = (await api('status')).files.find(f => f.path === 'batch/0');
  assert.deepEqual(batch.modules.map(m => m.node_id), ['m0', 'm1', 'm2', 'm3']);
  await post('stage', { all: true });
  await post('commit', { message: 'Large change' });
  await git('commit', '--allow-empty', '-m', 'No files');
  const latest = (await api('log', { query: { limit: 3 } })).commits;
  assert.equal(latest.length, 3);
  assert.deepEqual(latest[0].files, []);
  assert.equal(latest[1].files.length, 40);
  assert.deepEqual(latest[1].modules, batch.modules);
  assert.deepEqual(latest[2].files, [source]);
  console.log('PASS log file cap, empty commits, module cap and deduplication');
  mkdirSync(join(root, 'large'));
  for (let n = 0; n < 2000; n++) write(`large/${n}`, '');
  const capped = await api('tree');
  assert.equal(capped.files.length, 2000);
  assert.equal(capped.total, 2049);
  assert.ok(capped.truncated);

  const linkedId = await register(other);
  const sub = await register(join(root, 'src'));
  assert.equal((await api('status', { project: linkedId })).branch, 'linked');
  assert.equal((await api('status', { project: sub })).is_git, false);
  await api('stage', { project: sub, body: { all: true }, expected: 400 });
  await post('stage', { all: true, project_id: linkedId }, 409);
  await api('stage', { project: null, body: { all: true }, expected: 400 });
  await api('status', { project: null, expected: 400 });
  await api('stage', { expected: 405 });
  await api('log', { body: {}, expected: 405 });
  for (const op of ['stage', 'unstage', 'discard', 'commit', 'checkout', 'push']) {
    assert.equal((await api(op, { project: 'demo', body: {}, expected: 403 })).code, 'DEMO_READ_ONLY');
  }
  for (const op of ['status', 'branches', 'log', 'tree', 'diff']) assert.equal((await api(op, { project: 'demo' })).is_git, false);
  const plainId = await register(plain);
  for (const name of ['.git', 'node_modules', 'nested']) {
    mkdirSync(join(plain, name));
    writeFileSync(join(plain, name, 'index.js'), '');
  }
  writeFileSync(join(plain, '.env'), secret);
  symlinkSync(root, join(plain, 'other'));
  await api('diff', { project: plainId, query: { path: 'other/notes.txt' }, expected: 403 });
  const plainTree = await api('tree', { project: plainId });
  assert.equal(plainTree.is_git, false);
  assert.deepEqual(plainTree.files.map(f => f.path), ['nested/index.js', 'outside.txt']);
  for (let n = 0; n < 2000; n++) writeFileSync(join(plain, String(n)), '');
  const many = await api('tree', { project: plainId });
  assert.ok(many.truncated && many.files.length === 2000 && many.total === 2002);
  assert.equal(await git('diff', '--cached', '--name-only'), '');
  for (const dir of [root, plain, other, join(root, 'src')]) assert.ok(!existsSync(join(dir, '.pipeline')));
  console.log(`PASS isolation, demo, non-Git fallback, tree cap, no project metadata (${requests} HTTP checks)`);
} finally {
  socket?.terminate();
  await server?.close();
  rmSync(temp, { recursive: true, force: true });
}
