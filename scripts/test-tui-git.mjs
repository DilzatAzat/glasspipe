#!/usr/bin/env node
// node scripts/test-tui-git.mjs   (after `npm run build --prefix cli`)
// V1.5 TUI: [4 Git] workbench, file tree overlay, top-bar Git badge, card change marks,
// clickable footer hints, and the real Client's request paths against a stub service.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '../cli/dist/cli/tui/client.js';
import { State } from '../cli/dist/cli/tui/state.js';
import { render } from '../cli/dist/cli/tui/render.js';
import { displayWidth, stripAnsi } from '../cli/dist/cli/tui/width.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const banned = /锚点|处待核对|定位失效|扫描发现|分支续接|任务包|存为备忘/;
let groups = 0;
const pass = (label) => {
  groups++;
  console.log('PASS', label);
};
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
const press = async (s, key) => {
  await s.handle(key.length === 1 ? { text: key } : key);
  await settle();
};
const click = async (s, col, row) => {
  await s.handle({ kind: 'mouse', action: 'click', col, row });
  await settle();
};
const wheel = async (s, col, row, action = 'wheelDown') => {
  await s.handle({ kind: 'mouse', action, col, row });
  await settle();
};
const plain = (s, w = 120, h = 20) => render(s, w, h).map(stripAnsi);
function bounds(rows, w, h) {
  assert.equal(rows.length, h);
  for (const row of rows) {
    assert(displayWidth(row) <= w, `${displayWidth(row)} > ${w}: ${stripAnsi(row)}`);
    assert.doesNotMatch(stripAnsi(row), /[\x00-\x1f\x7f-\x9f]/);
  }
}
/** Every screen size, plain and colored: cell bounds and no banned copy. */
function frames(s, expected) {
  for (const [w, h] of [[140, 20], [120, 16], [100, 24], [84, 18], [80, 24], [60, 20], [56, 14], [48, 14]])
    for (const color of [false, true]) {
      const rows = render(s, w, h, color);
      bounds(rows, w, h);
      const text = rows.map(stripAnsi).join('\n');
      assert.doesNotMatch(text, banned, `${w}x${h}`);
      if (expected && !color && w >= 100) assert.match(text, expected, `${w}x${h}`);
    }
}
/** Screen position of the first occurrence of `needle` in a rendered row. */
function find(rows, needle, from = 0) {
  for (let y = from; y < rows.length; y++) {
    const i = rows[y].indexOf(needle);
    if (i >= 0) return { col: displayWidth(rows[y].slice(0, i)), row: y };
  }
  throw Error(`not on screen: ${needle}\n${rows.join('\n')}`);
}

// ---- fixture: a map with two architecture modules and one journey step ----
const mod = (node_id, title) => ({ board_id: 'live', node_id, title });
const snapshot = () => ({
  instance_id: 'i1',
  stream_id: 's1',
  seq: 1,
  project_id: 'proj',
  project_name: '演示项目',
  is_demo: false,
  runs: [],
  requests: [],
  node_freshness: {},
  boards: {
    live: {
      board_id: 'live',
      title: '系统架构',
      dimension: 'architecture',
      nodes: [
        { id: 'api', title: '接口层', layer: '入口', anchors: [{ path: 'src/api.ts' }] },
        { id: 'scan', title: '代码感知', layer: '核心', anchors: [{ path: 'src/scan.ts' }] },
      ],
      edges: [{ source: 'api', target: 'scan' }],
    },
    journey: {
      board_id: 'journey',
      title: '用户全流程',
      dimension: 'journey',
      view_mode: 'tree',
      nodes: [{ id: 'open', title: '打开首页' }],
      edges: [],
    },
  },
});
const file = (path, over) => ({
  path,
  index: ' ',
  working: ' ',
  staged: false,
  unstaged: false,
  untracked: false,
  modules: [],
  ...over,
});
function statusOf(files, over = {}) {
  return {
    project_id: 'proj',
    is_git: true,
    branch: 'main',
    head: 'abc1234def5678',
    detached: false,
    ahead: 1,
    behind: 0,
    staged_count: files.filter((f) => f.staged).length,
    unstaged_count: files.filter((f) => f.unstaged).length,
    untracked_count: files.filter((f) => f.untracked).length,
    files,
    ...over,
  };
}
const initialFiles = () => [
  file('src/scan.ts', { index: 'M', staged: true, additions: 12, deletions: 3, modules: [mod('scan', '代码感知')] }),
  file('src/watch.ts', { working: 'M', unstaged: true, additions: 4, deletions: 1, modules: [mod('scan', '代码感知')] }),
  file('src/api.ts', { index: 'M', working: 'M', staged: true, unstaged: true, additions: 2, deletions: 2, modules: [mod('api', '接口层')] }),
  file('notes.md', { index: '?', working: '?', untracked: true }),
];

/** In-memory Git service: applies stage/unstage/discard/commit/checkout like git would. */
function fakeGit() {
  const calls = [];
  let files = initialFiles();
  let branch = 'main';
  let commits = [
    { hash: 'c0ffee0000', short_hash: 'c0ffee0', subject: '改进代码感知', author: 'Dev', relative_time: '2 小时前', files: ['src/scan.ts'], modules: [mod('scan', '代码感知')] },
    { hash: 'beef000000', short_hash: 'beef000', subject: '更新文档', author: 'Dev', relative_time: '1 天前', files: ['README.md'], modules: [] },
  ];
  const status = () => statusOf(structuredClone(files), { branch });
  const select = (t) => (t.all ? files : files.filter((f) => t.paths.includes(f.path)));
  const api = {
    calls,
    pushes: 0,
    failCheckout: false,
    gitStatus: async () => (calls.push(['status']), status()),
    gitDiff: async (t) => {
      calls.push(['diff', t]);
      if (t.commit) return { project_id: 'proj', path: '', commit: t.commit, has_changes: true, truncated: false, diff: '@@ -1 +1 @@\n-提交前\n+提交后', stats: { additions: 1, deletions: 1 }, files_changed: [{ path: 'src/scan.ts', status: 'M', additions: 1, deletions: 1 }] };
      const lines = Array.from({ length: 60 }, (_, i) => `+第 ${i + 1} 行`).join('\n');
      return { project_id: 'proj', path: t.path, staged: t.staged, has_changes: true, truncated: false, diff: `@@ -1 +1,60 @@\n-${t.staged ? '暂存区旧' : '工作区旧'}\n${lines}`, stats: { additions: 60, deletions: 1 } };
    },
    gitBranches: async () => (calls.push(['branches']), {
      project_id: 'proj',
      is_git: true,
      current: branch,
      branches: ['main', 'feat/tree'].map((name) => ({ name, current: name === branch, head: name === 'main' ? 'abc1234' : 'def5678', subject: name === 'main' ? '主线提交' : '文件树', ahead: 0, behind: name === 'main' ? 0 : 2 })),
      worktrees: [{ path: '/repo', branch, head: 'abc1234', current: true }, { path: '/repo-tree', branch: 'feat/x', head: 'def5678', current: false }],
    }),
    gitLog: async (limit) => (calls.push(['log', limit]), { project_id: 'proj', is_git: true, commits }),
    tree: async () => (calls.push(['tree']), {
      project_id: 'proj',
      truncated: false,
      total: 4,
      files: [
        { path: 'src/scan.ts', modules: [mod('scan', '代码感知')] },
        { path: 'src/api.ts', modules: [mod('api', '接口层')] },
        { path: 'src/util/fmt.ts', modules: [] },
        { path: 'README.md', modules: [] },
      ],
    }),
    gitStage: async (t) => {
      calls.push(['stage', t]);
      for (const f of select(t)) Object.assign(f, { staged: true, unstaged: false, untracked: false, index: f.untracked ? 'A' : f.index === ' ' ? 'M' : f.index, working: ' ' });
      return { project_id: 'proj', ok: true, status: status() };
    },
    gitUnstage: async (t) => {
      calls.push(['unstage', t]);
      for (const f of select(t)) Object.assign(f, { staged: false, unstaged: true, index: ' ', working: 'M' });
      return { project_id: 'proj', ok: true, status: status() };
    },
    gitDiscard: async (path, untracked) => {
      calls.push(['discard', path, untracked]);
      files = files.flatMap((f) => (f.path !== path ? [f] : f.staged ? [{ ...f, unstaged: false, working: ' ' }] : []));
      return { project_id: 'proj', ok: true, status: status() };
    },
    gitCommit: async (message) => {
      calls.push(['commit', message]);
      const staged = files.filter((f) => f.staged);
      commits = [{ hash: 'f00d000000', short_hash: 'f00d000', subject: message, author: 'Dev', relative_time: '刚刚', files: staged.map((f) => f.path), modules: [] }, ...commits];
      files = files.flatMap((f) => (!f.staged ? [f] : f.unstaged ? [{ ...f, staged: false, index: ' ' }] : []));
      return { project_id: 'proj', ok: true, hash: 'f00d000000', subject: message, status: status() };
    },
    gitCheckout: async (name) => {
      calls.push(['checkout', name]);
      if (api.failCheckout) {
        const { ApiError } = await import('../cli/dist/cli/tui/client.js');
        throw new ApiError(409, 'CHECKOUT_CONFLICT', '工作区有未提交的改动，无法切换分支');
      }
      branch = name;
      return { project_id: 'proj', ok: true, branch: name, status: status() };
    },
    gitPush: async () => (calls.push(['push']), api.pushes++, { project_id: 'proj', ok: true, output: 'ok', status: status() }),
    file: async (source) => (calls.push(['file', source.path]), { kind: 'file', content: `// ${source.path}`, start_line: 1, truncated: false }),
    diff: async (path) => (calls.push(['mapdiff', path]), { path, diff: '-a\n+b', truncated: false, stats: { additions: 1, deletions: 1 } }),
    search: async () => ({ hits: [] }),
    createRequest: async (d) => (calls.push(['request', d]), { request: { id: 'R1' } }),
    updateRequest: async () => ({}),
    rescan: async () => ({ seq: 2 }),
  };
  return api;
}
async function workbench(api = fakeGit(), view = 'arch') {
  const s = new State(snapshot(), api, view);
  s.connected = true;
  await s.refreshGit();
  return { s, api };
}
const last = (api, kind) => api.calls.filter((c) => c[0] === kind).at(-1);

// 1. Top-bar badge and card change marks; the 1/2/3 tabs keep their places.
{
  const { s } = await workbench();
  const rows = plain(s, 140, 18);
  assert.match(rows[0], /\[4 Git ⎇ main ↑1 ✎3 ●2\] \[1 工作白盒\] \[2 用户全流程\]▸\[3 系统架构\]$/);
  // Cards: 代码感知 has one staged and one working-tree file; 接口层 has one of each.
  assert.match(rows.join('\n'), /代码感知.*✎1 ●1/);
  assert.match(rows.join('\n'), /接口层.*✎1 ●1/);
  // Narrow: the badge yields first, the map tabs stay.
  for (const w of [80, 56, 48]) {
    const top = plain(s, w, 14)[0];
    assert.match(top, /\[3( 系统架构| 架构)?\]$/, top);
    assert(displayWidth(top) <= w);
  }
  // Not a repository, or a service without Git: no badge and no card marks.
  const none = new State(snapshot(), { ...fakeGit(), gitStatus: async () => statusOf([], { is_git: false, branch: null }) }, 'arch');
  await none.refreshGit();
  assert.doesNotMatch(plain(none, 140, 18).join('\n'), /⎇|✎|●\d/);
  const legacy = new State(snapshot(), { file: async () => ({}) }, 'arch');
  await legacy.refreshGit();
  assert.match(plain(legacy, 140, 18)[0], /\[4 Git\] \[1 工作白盒\]/);
  frames(s, /代码感知/);
  pass('top-bar Git badge (⎇ main ↑1 ✎3 ●2), card marks ✎N/●N, map tabs unchanged, legacy service degrades');
}

// 2. [4 Git] by key and by mouse; [变更][分支][日志] by Tab, b/l and mouse.
{
  const { s, api } = await workbench();
  let rows = plain(s, 140, 20);
  await click(s, find(rows, '[4 Git').col + 2, 0);
  assert.equal(s.view, 'git');
  assert.equal(s.git.tab, 'changes');
  rows = plain(s, 140, 20);
  assert.match(rows[0], /▸\[4 Git/);
  assert.match(rows[1], /^\[变更\] \[分支\] \[日志\]/);
  await click(s, find(rows, '[分支]').col + 1, 1);
  assert.equal(s.git.tab, 'branches');
  await click(s, find(rows, '[日志]').col + 1, 1);
  assert.equal(s.git.tab, 'log');
  assert.deepEqual(last(api, 'log'), ['log', 25]);
  await press(s, 'tab');
  assert.equal(s.git.tab, 'changes');
  await press(s, 'b');
  assert.equal(s.git.tab, 'branches');
  await press(s, 'l');
  assert.equal(s.git.tab, 'log');
  await press(s, 'tab');
  await press(s, '3');
  assert.equal(s.view, 'arch');
  await press(s, '4');
  assert.equal(s.view, 'git');
  // Tab in the map views still cycles the three maps only.
  await press(s, '1');
  for (const want of ['journey', 'arch', 'work']) {
    await press(s, 'tab');
    assert.equal(s.view, want);
  }
  pass('[4 Git] via key 4 and header click; [变更][分支][日志] via click, Tab, b and l; map Tab unchanged');
}

// 3. 变更: grouped by module, every file listed once per module, live diff on the right.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  const rows = plain(s, 140, 24);
  const body = rows.join('\n');
  for (const group of ['◆ 接口层 (1)', '◆ 代码感知 (2)', '◆ 其他文件 (1)']) assert(body.includes(group), group);
  assert.match(body, /\[◐\] M src\/api\.ts +\+2 -2/);
  assert.match(body, /\[●\] M src\/scan\.ts +\+12 -3/);
  assert.match(body, /\[ \] M src\/watch\.ts +\+4 -1/);
  assert.match(body, /\[ \] \? notes\.md/);
  // Every status file is on screen.
  for (const f of initialFiles()) assert(body.includes(f.path), f.path);
  // Wide: two columns. The first file is selected; its working-tree diff is on the right.
  assert.equal(s.gitChanges[s.git.index.changes].file.path, 'src/api.ts');
  assert.match(rows[2], /│M src\/api\.ts · 未暂存的改动  t 切换/);
  assert.match(body, /-工作区旧/);
  assert.deepEqual(last(api, 'diff'), ['diff', { path: 'src/api.ts', staged: false }]);
  // t shows the staged side of a partly staged file.
  await press(s, 't');
  assert.deepEqual(last(api, 'diff'), ['diff', { path: 'src/api.ts', staged: true }]);
  assert.match(plain(s, 140, 24).join('\n'), /-暂存区旧/);
  // J/K and the wheel over the right pane scroll the diff, not the list.
  const index = s.git.index.changes;
  await press(s, 'J');
  assert.equal(s.git.diffScroll, 3);
  await press(s, 'K');
  assert.equal(s.git.diffScroll, 0);
  const pane = s.git.pane;
  await wheel(s, pane.x + 2, pane.y + 3);
  assert.equal(s.git.diffScroll, 3);
  assert.equal(s.git.index.changes, index);
  // The wheel over the list moves the selection.
  await wheel(s, 2, 4);
  assert.notEqual(s.git.index.changes, index);
  // Narrow: list on top, detail below.
  const narrow = plain(s, 60, 20).join('\n');
  assert.match(narrow, /─ 详情 ─/);
  frames(s, /\[变更\]/);
  pass('变更 grouped by module (◆ 接口层 / ◆ 代码感知 / ◆ 其他文件), all files, right-pane diff, t side, J/K and wheel scroll');
}

// 4. stage / unstage / stage module / stage all / commit.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  const pick = (path) => {
    s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === path);
    assert(s.git.index.changes >= 0, path);
  };
  pick('src/watch.ts');
  await press(s, 's');
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/watch.ts'] }]);
  assert.match(s.notice, /已暂存 src\/watch\.ts/);
  assert.equal(s.gitChanges[s.git.index.changes].file.path, 'src/watch.ts', 'selection follows the file');
  await press(s, ' ');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/watch.ts'] }]);
  // Group header: stage the whole module, then unstage it.
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'group' && r.title === '代码感知');
  await press(s, 's');
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/scan.ts', 'src/watch.ts'] }]);
  assert.match(s.notice, /已暂存 「代码感知」的 2 个文件/);
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/scan.ts', 'src/watch.ts'] }]);
  // Clicking the [ ] box stages that file.
  let rows = plain(s, 140, 24);
  const box = find(rows, 'notes.md');
  await click(s, 3, box.row);
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['notes.md'] }]);
  // S: everything staged, then everything unstaged.
  await press(s, 'S');
  assert.deepEqual(last(api, 'stage'), ['stage', { all: true }]);
  assert(s.git.status.files.every((f) => f.staged && !f.unstaged));
  await press(s, 'S');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { all: true }]);
  // c without staged files: a friendly hint, no overlay.
  await press(s, 'c');
  assert.equal(s.panel, undefined);
  assert.equal(s.notice, '请先按 s 暂存改动');
  pick('src/scan.ts');
  await press(s, 's');
  await press(s, 'c');
  assert.equal(s.panel.kind, 'commit');
  frames(s, /已暂存 1 个文件/);
  // Esc cancels; nothing is committed.
  await press(s, 'esc');
  assert.equal(s.panel, undefined);
  assert.equal(last(api, 'commit'), undefined);
  await press(s, 'c');
  await press(s, 'enter');
  assert.equal(s.notice, '请输入提交说明');
  // q is text inside the message, not quit.
  await s.handle({ text: '修复 q 扫描' });
  assert.equal(s.panel.text, '修复 q 扫描');
  assert(s.editing);
  await press(s, 'enter');
  assert.deepEqual(last(api, 'commit'), ['commit', '修复 q 扫描']);
  assert.equal(s.panel, undefined);
  assert.match(s.notice, /已提交 f00d000 修复 q 扫描/);
  assert(!s.git.status.files.some((f) => f.path === 'src/scan.ts'));
  pass('s / Space stage and unstage, module group header stages all its files, [ ] click, S all, c commit with message');
}

// 5. discard and push need an explicit y; Esc and n cancel.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await press(s, 'u');
  assert.equal(s.panel.kind, 'confirm');
  frames(s, /确认丢弃 src\/watch\.ts 的改动？按 y 确认 \/ Esc 取消/);
  await press(s, 'esc');
  await press(s, 'u');
  await press(s, 'n');
  // Unrelated keys never confirm.
  await press(s, 'u');
  for (const k of ['enter', 'tab', 'Y'.toLowerCase() === 'y' ? 'x' : 'x', 's']) await press(s, k);
  assert.equal(last(api, 'discard'), undefined, 'nothing discarded without y');
  if (!s.panel) await press(s, 'u');
  await press(s, 'y');
  assert.deepEqual(last(api, 'discard'), ['discard', 'src/watch.ts', false]);
  assert(!s.git.status.files.some((f) => f.path === 'src/watch.ts'));
  // An untracked file warns that it will be deleted.
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'notes.md');
  await press(s, 'u');
  assert.match(plain(s, 120, 24).join('\n'), /丢弃后会从磁盘删除/);
  await press(s, 'y');
  assert.deepEqual(last(api, 'discard'), ['discard', 'notes.md', true]);
  // A fully staged file has nothing to discard.
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/scan.ts');
  await press(s, 'u');
  assert.equal(s.panel, undefined);
  assert.equal(s.notice, '这个文件没有未暂存的改动');
  // Push.
  await press(s, 'P');
  assert.equal(s.panel.kind, 'confirm');
  frames(s, /确认推送分支 main 到远端？按 y 推送 \/ Esc 取消/);
  await press(s, 'esc');
  assert.equal(api.pushes, 0);
  await press(s, 'P');
  await press(s, 'y');
  assert.equal(api.pushes, 1);
  assert.equal(s.notice, '已推送 main');
  // Demo projects are read-only.
  const demo = new State({ ...snapshot(), is_demo: true }, fakeGit(), 'git');
  await press(demo, '4');
  await press(demo, 'S');
  assert.match(demo.notice, /只读/);
  pass('u discard and P push open explicit confirmations; only y acts; untracked delete warning; demo read-only');
}

// 6. Branches: list, worktrees, Enter switches, failures explained.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  await press(s, 'b');
  const body = plain(s, 140, 20).join('\n');
  assert.match(body, /\* main/);
  assert.match(body, / feat\/tree +↓2/);
  assert.match(body, /工作树 \(2\)/);
  assert.match(body, /\/repo-tree/);
  // Enter on the current branch does nothing harmful.
  await press(s, 'enter');
  assert.equal(last(api, 'checkout'), undefined);
  assert.match(s.notice, /已在分支 main 上/);
  await press(s, 'j');
  api.failCheckout = true;
  await press(s, 'enter');
  assert.deepEqual(last(api, 'checkout'), ['checkout', 'feat/tree']);
  assert.equal(s.notice, '工作区有未提交的改动，无法切换分支');
  api.failCheckout = false;
  await press(s, 'enter');
  assert.equal(s.notice, '已切换到分支 feat/tree');
  assert.equal(s.git.status.branch, 'feat/tree');
  assert.match(plain(s, 140, 20)[0], /⎇ feat\/tree/);
  frames(s, /工作树/);
  pass('分支: * current, ↑↓ counts, worktrees, Enter checkout with refreshed badge, failure reason in the footer');
}

// 7. Log: commits with module tags, file list and diff; Enter jumps to the module.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  await press(s, 'l');
  const body = plain(s, 140, 20).join('\n');
  assert.match(body, /c0ffee0 改进代码感知 \[代码感知\] +2 小时前/);
  assert.match(body, /M src\/scan\.ts {2}\+1 -1/);
  assert.match(body, /\+提交后/);
  assert.deepEqual(last(api, 'diff'), ['diff', { commit: 'c0ffee0000' }]);
  await press(s, 'J');
  await press(s, 'j');
  assert.deepEqual(last(api, 'diff'), ['diff', { commit: 'beef000000' }]);
  await press(s, 'enter');
  assert.equal(s.notice, '这次提交没有关联的架构模块');
  await press(s, 'k');
  await press(s, 'enter');
  assert.equal(s.view, 'arch');
  assert.equal(s.row.node.id, 'scan');
  pass('日志: hash · subject · [module] · time, changed files and diff on the right, Enter jumps to the module');
}

// 8. Enter / v / r on a changed file: map jump, source preview, request for its module.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  const pick = (path) => (s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === path));
  pick('src/watch.ts');
  await press(s, 'enter');
  assert.equal(s.view, 'arch');
  assert.equal(s.row.node.id, 'scan');
  await press(s, '4');
  pick('notes.md');
  await press(s, 'enter');
  assert.equal(s.panel.kind, 'file', 'no module: Enter opens the source');
  assert.deepEqual(last(api, 'file'), ['file', 'notes.md']);
  await press(s, 'esc');
  pick('src/api.ts');
  await press(s, 'v');
  assert.deepEqual(last(api, 'file'), ['file', 'src/api.ts']);
  await press(s, 'esc');
  await press(s, 'r');
  assert.equal(s.view, 'arch');
  assert.equal(s.panel.kind, 'compose');
  assert.equal(s.panel.target.node.id, 'api');
  await s.handle({ text: '补充错误处理' });
  await press(s, 'enter');
  assert.equal(last(api, 'request')[1].node_id, 'api');
  pass('Enter jumps to the changed file\'s module card, v previews source, r opens 提要求 for that module');
}

// 9. File tree: module and directory views, filter, fold, source/diff/stage, jump to module.
{
  const { s, api } = await workbench();
  await press(s, 'f');
  assert.equal(s.panel.kind, 'tree');
  assert.equal(s.panel.mode, 'module');
  let body = plain(s, 120, 24).join('\n');
  assert.match(body, /\[按架构模块\] {2}按目录/);
  assert.match(body, /▾ ◆ 接口层 \(1\)/);
  assert.match(body, /▾ ◆ 代码感知 \(2\)/);
  assert.match(body, /▾ ◆ 未归类文件/);
  // Live Git marks: staged ●, modified M, new ?.
  assert.match(body, /● src\/scan\.ts/);
  assert.match(body, /M src\/watch\.ts/);
  assert.match(body, /\? notes\.md/);
  frames(s, /文件树/);
  // Tab: directory view with module names on the right.
  await press(s, 'tab');
  assert.equal(s.panel.mode, 'dir');
  body = plain(s, 120, 24).join('\n');
  assert.match(body, /▾ src\//);
  assert.match(body, /▾ util\//);
  assert.match(body, /M api\.ts +接口层/);
  // Fold and unfold a directory.
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'dir' && r.name === 'util');
  await press(s, 'enter');
  assert(!plain(s, 120, 24).join('\n').includes('fmt.ts'));
  await press(s, 'enter');
  assert(plain(s, 120, 24).join('\n').includes('fmt.ts'));
  // Filter by module name, then by path.
  await press(s, '/');
  assert(s.editing);
  await s.handle({ text: '代码感知' });
  await settle();
  assert.deepEqual([...new Set(s.treeList.filter((r) => r.kind === 'file').map((r) => r.file.path))], ['src/scan.ts', 'src/watch.ts']);
  await press(s, 'enter');
  assert(!s.editing);
  await press(s, 'esc');
  assert.equal(s.panel.filter, '', 'first Esc clears the filter');
  assert.equal(s.panel.kind, 'tree');
  await press(s, '/');
  await s.handle({ text: 'README' });
  await press(s, 'enter');
  assert.deepEqual(s.treeList.filter((r) => r.kind === 'file').map((r) => r.file.path), ['README.md']);
  await press(s, 'esc');
  // Source and diff return to the tree on Esc.
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await press(s, 'enter');
  assert.equal(s.panel.kind, 'file');
  await press(s, 'esc');
  assert.equal(s.panel.kind, 'tree');
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await press(s, 'g');
  assert.equal(s.panel.kind, 'diff');
  assert.deepEqual(last(api, 'mapdiff'), ['mapdiff', 'src/watch.ts']);
  await press(s, 'esc');
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await press(s, 's');
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/watch.ts'] }]);
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'README.md');
  await press(s, 's');
  assert.equal(s.notice, '这个文件没有改动');
  // Mouse: click a row selects it, the view switch toggles mode, a second click opens it.
  let rows = plain(s, 120, 24);
  const mode = find(rows, '[按目录]');
  await click(s, mode.col, mode.row);
  assert.equal(s.panel.mode, 'module');
  rows = plain(s, 120, 24);
  const target = find(rows, 'src/api.ts', 2);
  await click(s, target.col, target.row);
  assert.equal(s.treeList[s.panel.index].file.path, 'src/api.ts');
  // m jumps to the file's architecture module.
  await press(s, 'm');
  assert.equal(s.panel, undefined);
  assert.equal(s.view, 'arch');
  assert.equal(s.row.node.id, 'api');
  // Without a tree endpoint, the tree lists the files the maps point at.
  const legacy = new State(snapshot(), { ...fakeGit(), tree: undefined }, 'arch');
  await press(legacy, 'f');
  assert(legacy.panel.fallback);
  assert.match(plain(legacy, 120, 24).join('\n'), /只显示地图关联的文件/);
  assert(legacy.treeList.some((r) => r.kind === 'file' && r.file.path === 'src/api.ts'));
  pass('f tree: 按架构模块 / 按目录 via Tab and click, Git marks, fold, / filter by module or path, Enter/v/g/s, m jumps, map-only fallback');
}

// 10. Footer hints are clickable; ? lists the new keys.
{
  const { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await settle();
  let rows = plain(s, 140, 20);
  const foot = rows.at(-1);
  for (const hint of ['s 暂存', 'c 提交', 'u 丢弃', 'P 推送', 'f 文件树']) assert(foot.includes(hint), hint);
  const at = (label) => s.footerHits.find((h) => h.x === find(rows, label, rows.length - 1).col);
  assert.deepEqual(at('s 暂存').key, { text: 's' });
  await click(s, at('s 暂存').x + 1, rows.length - 1);
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/watch.ts'] }]);
  rows = plain(s, 140, 20);
  await click(s, find(rows, 'P 推送', rows.length - 1).col, rows.length - 1);
  assert.equal(s.panel?.kind, 'confirm');
  await press(s, 'esc');
  rows = plain(s, 140, 20);
  await click(s, find(rows, 'f 文件树', rows.length - 1).col, rows.length - 1);
  assert.equal(s.panel?.kind, 'tree');
  await press(s, 'esc');
  // On a map, v 源码 / g 差异 / r 提要求 are buttons too.
  await press(s, '3');
  render(s, 140, 20);
  rows = plain(s, 140, 20);
  await click(s, find(rows, 'v 源码', rows.length - 1).col, rows.length - 1);
  assert.equal(s.panel?.kind, 'file');
  await press(s, 'esc');
  await press(s, '?');
  const help = plain(s, 140, 36).join('\n');
  for (const k of ['4 Git', 'f 文件树', 'S 全部', 'P 推送']) assert(help.includes(k), k);
  pass('footer hints are clickable (s 暂存, P 推送, f 文件树, v 源码); ? help lists 4 Git, f 文件树 and Git keys');
}

// 11. Live refresh, not a repository, and the real Client against a stub service.
{
  const api = fakeGit();
  const s = new State(snapshot(), api, 'arch');
  let repaints = 0;
  s.changed = () => repaints++;
  s.update({ ...snapshot(), seq: 2 });
  s.update({ ...snapshot(), seq: 3 });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(api.calls.filter((c) => c[0] === 'status').length, 1, 'debounced to one status read');
  assert.equal(repaints, 1);
  s.dispose();
  const plainRepo = new State(snapshot(), { ...fakeGit(), gitStatus: async () => statusOf([], { is_git: false, branch: null }) }, 'git');
  await press(plainRepo, '4');
  assert.match(plain(plainRepo, 120, 16).join('\n'), /当前项目不是 Git 仓库/);
  const legacy = new State(snapshot(), { file: async () => ({}) }, 'git');
  await press(legacy, '4');
  assert.match(plain(legacy, 120, 16).join('\n'), /暂不支持 Git 工作台/);

  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: body && JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ project_id: 'p/1', ok: true, status: statusOf([]) }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const client = new Client(server.address().port, 'p/1');
  try {
    await client.gitStatus();
    await client.gitDiff({ path: 'a b.ts', staged: true });
    await client.gitDiff({ commit: 'abc' });
    await client.gitBranches();
    await client.gitLog();
    await client.tree();
    await client.gitStage({ paths: ['a.ts'] });
    await client.gitUnstage({ all: true });
    await client.gitDiscard('n.md', true);
    await client.gitDiscard('m.ts', false);
    await client.gitCommit('msg');
    await client.gitCheckout('dev');
    await client.gitPush();
  } finally {
    client.close();
    server.close();
  }
  const q = { project_id: 'p/1' };
  assert.deepEqual(seen, [
    { method: 'GET', path: '/api/git/status', query: q, body: '' },
    { method: 'GET', path: '/api/git/diff', query: { path: 'a b.ts', staged: '1', ...q }, body: '' },
    { method: 'GET', path: '/api/git/diff', query: { commit: 'abc', ...q }, body: '' },
    { method: 'GET', path: '/api/git/branches', query: q, body: '' },
    { method: 'GET', path: '/api/git/log', query: { limit: '25', ...q }, body: '' },
    { method: 'GET', path: '/api/tree', query: q, body: '' },
    { method: 'POST', path: '/api/git/stage', query: q, body: { paths: ['a.ts'] } },
    { method: 'POST', path: '/api/git/unstage', query: q, body: { all: true } },
    { method: 'POST', path: '/api/git/discard', query: q, body: { path: 'n.md', untracked: true } },
    { method: 'POST', path: '/api/git/discard', query: q, body: { path: 'm.ts' } },
    { method: 'POST', path: '/api/git/commit', query: q, body: { message: 'msg' } },
    { method: 'POST', path: '/api/git/checkout', query: q, body: { branch: 'dev' } },
    { method: 'POST', path: '/api/git/push', query: q, body: {} },
  ]);
  pass('debounced live status refresh, not-a-repo and legacy-service messages, Client paths/queries/bodies match the API contract');
}

// 12. 7 banned terms: 0 in TUI sources, the built TUI and the CLI entry.
{
  const files = [
    ...readdirSync(join(root, 'cli/src/tui')).map((f) => join(root, 'cli/src/tui', f)),
    ...readdirSync(join(root, 'cli/dist/cli/tui')).filter((f) => f.endsWith('.js')).map((f) => join(root, 'cli/dist/cli/tui', f)),
    join(root, 'cli/src/cli.ts'),
    fileURLToPath(import.meta.url),
  ];
  for (const f of files) {
    const text = readFileSync(f, 'utf8').replace(/const banned = \/.*\/;/, '');
    assert.doesNotMatch(text, banned, f);
  }
  pass(`0 banned terms in ${files.length} TUI source and build files`);
}

console.log(`\n${groups} groups passed`);
