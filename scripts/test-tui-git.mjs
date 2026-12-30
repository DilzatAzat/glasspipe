#!/usr/bin/env node
// node scripts/test-tui-git.mjs   (after `npm run build --prefix cli`)
// V1.5 TUI: [4 Git] workbench, file tree overlay, top-bar Git badge, card change marks,
// clickable footer hints, and the real Client's request paths against a stub service.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, Client } from '../cli/dist/cli/tui/client.js';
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
  let head = 'abc1234';
  const status = () => statusOf(structuredClone(files), { branch, head });
  const reject = (message, status = 400) => {
    throw new ApiError(status, 'INVALID_INPUT', message);
  };
  // Like the service (gitOps.ts stage()): stage takes files with a working-tree column,
  // unstage files with an index column; any other path rejects the whole request.
  const applicable = (f, unstage) => (unstage ? f.staged : f.unstaged || f.untracked);
  const select = (t, unstage) => {
    if (t.all) return files.filter((f) => applicable(f, unstage));
    return t.paths.map((p) => {
      const f = files.find((x) => x.path === p) ?? files.find((x) => unstage && x.orig_path === p && x.index === 'R');
      if (!f || !applicable(f, unstage)) reject('File has no applicable changes');
      return f;
    });
  };
  const api = {
    calls,
    pushes: 0,
    failCheckout: false,
    /** Lets a test change the repository behind the TUI's back (another terminal). */
    external(change) {
      if (change.branch !== undefined) branch = change.branch;
      if (change.head !== undefined) head = change.head;
      if (change.files) files = change.files(files);
    },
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
      for (const f of select(t, false)) Object.assign(f, { staged: true, unstaged: false, untracked: false, index: f.untracked ? 'A' : f.index === ' ' ? 'M' : f.index, working: ' ' });
      return { project_id: 'proj', ok: true, status: status() };
    },
    gitUnstage: async (t) => {
      calls.push(['unstage', t]);
      const chosen = select(t, true);
      // Unstaging only the new side of a rename leaves its staged deletion behind.
      for (const f of chosen.filter((f) => f.index === 'R' && !t.all && !t.paths.includes(f.orig_path))) {
        files.push(file(f.orig_path, { index: 'D', staged: true, modules: f.modules }));
        Object.assign(f, { staged: false, untracked: true, index: '?', working: '?', orig_path: undefined });
      }
      for (const f of chosen.filter((f) => f.staged && f.index !== '?'))
        Object.assign(f, { staged: false, unstaged: true, index: ' ', working: 'M', orig_path: undefined });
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
        throw new ApiError(409, 'CHECKOUT_CONFLICT', '工作区有未提交的改动，无法切换分支');
      }
      branch = name;
      return { project_id: 'proj', ok: true, status: status() };
    },
    // Like T-1229-05: the service checks the confirmed branch and HEAD inside its lock.
    gitPush: async (expected) => {
      calls.push(['push', expected]);
      if (expected?.expected_branch !== branch || expected?.expected_head !== head)
        throw new ApiError(409, 'GIT_TARGET_CHANGED', 'Branch or HEAD changed');
      api.pushes++;
      return { project_id: 'proj', ok: true, output: 'ok', status: status() };
    },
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

// 1. Top-bar badge and card change marks; tabs read 1 2 3 4 from left to right.
{
  const { s } = await workbench();
  const rows = plain(s, 140, 18);
  assert.match(rows[0], /\[1 工作白盒\] \[2 用户全流程\]▸\[3 系统架构\] \[4 Git ⎇ main ↑1 ✎3 ●2\]$/);
  // Cards: 代码感知 has one staged and one working-tree file; 接口层 has one of each.
  assert.match(rows.join('\n'), /代码感知.*✎1 ●1/);
  assert.match(rows.join('\n'), /接口层.*✎1 ●1/);
  // Narrow: the badge yields first (Git ⎇ … → Git → [4]), then the map names; 1 2 3 4 always.
  const order = (top) => [...top.matchAll(/\[(\d)/g)].map((m) => m[1]).join('');
  let stage = 0;
  for (let w = 160; w >= 1; w--) {
    const top = plain(s, w, 14)[0];
    assert(displayWidth(top) <= w, `${w}: ${top}`);
    const seen = order(top);
    assert('1234'.startsWith(seen), `${w}: tabs out of order: ${top}`);
    if (w >= 24) assert.equal(seen, '1234', `${w}: all four tabs: ${top}`);
    // The badge goes before any map tab shortens.
    const now = /\[4 Git ⎇/.test(top) ? 0 : /\[4 Git\]/.test(top) ? 1 : 2;
    assert(now >= stage, `${w}: badge came back: ${top}`);
    stage = now;
    if (/\[4 Git ⎇/.test(top)) assert.match(top, /\[1 工作白盒\] \[2 用户全流程\]▸\[3 系统架构\]/, `${w}: map names before the badge`);
    // Click areas sit exactly on the painted tabs.
    for (const t of s.tabs) {
      const cell = [...top].reduce((acc, ch) => { if (acc.x < t.x) acc.x += displayWidth(ch), acc.i++; return acc; }, { x: 0, i: 0 });
      const label = [...top].slice(cell.i).join('');
      // A tab cut by the edge (`[…`) still sends its own view.
      assert.match(label, new RegExp(`^[▸ ]?(\\[${['work', 'journey', 'arch', 'git'].indexOf(t.view) + 1}|\\[?…)`), `${w}: ${t.view} hit at ${t.x}: ${top}`);
    }
  }
  for (const w of [80, 56, 48]) {
    const top = plain(s, w, 14)[0];
    assert.match(top, /\[1[^\]]*\] \[2[^\]]*\]▸\[3[^\]]*\] \[4[^\]]*\]$/, top);
  }
  // Not a repository, or a service without Git: no badge and no card marks.
  const none = new State(snapshot(), { ...fakeGit(), gitStatus: async () => statusOf([], { is_git: false, branch: null }) }, 'arch');
  await none.refreshGit();
  assert.doesNotMatch(plain(none, 140, 18).join('\n'), /⎇|✎|●\d/);
  const legacy = new State(snapshot(), { file: async () => ({}) }, 'arch');
  await legacy.refreshGit();
  assert.match(plain(legacy, 140, 18)[0], /\[3 系统架构\] \[4 Git\]$/);
  frames(s, /代码感知/);
  pass('top bar reads [1] [2] [3] [4 Git ⎇ main ↑1 ✎3 ●2]; badge yields before map names; 1..160 cols bounded with exact hit areas; card marks; legacy degrades');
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
  assert.deepEqual(last(api, 'log'), ['log', 30]);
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
  for (const group of ['── ◆ 接口层 (1)', '── ◆ 代码感知 (2)', '── ◆ 其他文件 (1)']) assert(body.includes(group), group);
  assert.match(body, /\[◐\] M src\/api\.ts +\+2 -2/);
  assert.match(body, /\[●\] M src\/scan\.ts +\+12 -3/);
  assert.match(body, /\[ \] M src\/watch\.ts +\+4 -1/);
  assert.match(body, /\[ \] \? notes\.md/);
  // Every status file is on screen.
  for (const f of initialFiles()) assert(body.includes(f.path), f.path);
  // Wide: two columns. The first file is selected; its working-tree diff is on the right.
  assert.equal(s.gitChanges[s.git.index.changes].file.path, 'src/api.ts');
  assert.match(rows[2], /╮╭─未暂存改动 · J\/K 滚动─/);
  assert.match(rows[3], /││M src\/api\.ts · 未暂存的改动  t 切换 +│$/);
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
  // The wheel over the focused list moves the selection.
  await wheel(s, 2, s.git.rows.find((r) => r.tab === 'changes').y);
  assert.notEqual(s.git.index.changes, index);
  // Narrow: list on top, detail below.
  const narrow = plain(s, 60, 20).join('\n');
  assert.match(narrow, /╭─文件 · 变更─/);
  assert.match(narrow, /╯\n╭─[^\[]/);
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
  // Group header (B3): scan.ts is already staged, watch.ts is not. Staging the module sends only
  // the file with working-tree changes; then everything is staged and s unstages both.
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'group' && r.title === '代码感知');
  await press(s, 's');
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/watch.ts'] }]);
  assert.match(s.notice, /已暂存 「代码感知」的 1 个文件/);
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/scan.ts', 'src/watch.ts'] }]);
  assert.match(s.notice, /已取消暂存 「代码感知」的 2 个文件/);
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
    await client.gitDiff({ commit: 'abc1234' });
    await client.gitBranches();
    await client.gitLog();
    await client.tree();
    await client.gitStage({ paths: ['a.ts'] });
    await client.gitUnstage({ all: true });
    await client.gitDiscard('n.md', true);
    await client.gitDiscard('m.ts', false);
    await client.gitCommit('msg');
    await client.gitCheckout('dev');
    await client.gitPush({ expected_branch: 'main', expected_head: 'abc1234' });
  } finally {
    client.close();
    server.close();
  }
  const q = { project_id: 'p/1' };
  assert.deepEqual(seen, [
    { method: 'GET', path: '/api/git/status', query: q, body: '' },
    { method: 'GET', path: '/api/git/diff', query: { path: 'a b.ts', staged: '1', ...q }, body: '' },
    { method: 'GET', path: '/api/git/diff', query: { commit: 'abc1234', ...q }, body: '' },
    { method: 'GET', path: '/api/git/branches', query: q, body: '' },
    { method: 'GET', path: '/api/git/log', query: { limit: '25', ...q }, body: '' },
    { method: 'GET', path: '/api/tree', query: q, body: '' },
    { method: 'POST', path: '/api/git/stage', query: q, body: { paths: ['a.ts'] } },
    { method: 'POST', path: '/api/git/unstage', query: q, body: { all: true } },
    { method: 'POST', path: '/api/git/discard', query: q, body: { path: 'n.md', untracked: true } },
    { method: 'POST', path: '/api/git/discard', query: q, body: { path: 'm.ts' } },
    { method: 'POST', path: '/api/git/commit', query: q, body: { message: 'msg' } },
    { method: 'POST', path: '/api/git/checkout', query: q, body: { branch: 'dev' } },
    { method: 'POST', path: '/api/git/push', query: q, body: { expected_branch: 'main', expected_head: 'abc1234' } },
  ]);
  pass('debounced live status refresh, not-a-repo and legacy-service messages, Client paths/queries/bodies match the API contract');
}

/** A promise the test resolves by hand: a service call held in flight. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
const pickFile = (s, path) => {
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === path);
  assert(s.git.index.changes >= 0, path);
};

// B1. Push and discard confirmations are bound to the branch, HEAD and file they showed.
{
  // Another terminal switches branch while the push confirmation is open: it closes itself.
  let { s, api } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  await press(s, 'P');
  assert.equal(s.panel?.kind, 'confirm');
  api.external({ branch: 'other' });
  await s.refreshGit();
  assert.equal(s.panel, undefined, 'stale push confirmation closed by the refresh');
  assert.equal(s.notice, '分支或提交已变化，已取消推送，请重新确认');
  await press(s, 'y');
  assert.equal(last(api, 'push'), undefined, 'zero pushes after the branch changed');

  // The change lands between the last refresh and y: the re-check before sending catches it.
  ({ s, api } = await workbench(fakeGit(), 'git'));
  await press(s, '4');
  await press(s, 'P');
  api.external({ head: 'fff0000' });
  await press(s, 'y');
  assert.equal(last(api, 'push'), undefined, 'zero pushes after HEAD moved');
  assert.equal(s.panel, undefined);
  assert.match(s.notice, /已取消推送，请重新确认/);

  // A status read that fails at y cancels too.
  ({ s, api } = await workbench(fakeGit(), 'git'));
  await press(s, '4');
  await press(s, 'P');
  const real = api.gitStatus;
  api.gitStatus = async () => {
    throw new ApiError(503, 'DAEMON_DRAINING', '服务正在重启');
  };
  await press(s, 'y');
  api.gitStatus = real;
  assert.equal(last(api, 'push'), undefined);
  assert.match(s.notice, /无法确认 Git 状态.*已取消，请重新确认/);

  // Unchanged: the push carries the confirmed branch and HEAD.
  ({ s, api } = await workbench(fakeGit(), 'git'));
  await press(s, '4');
  await press(s, 'P');
  await press(s, 'y');
  assert.deepEqual(last(api, 'push'), ['push', { expected_branch: 'main', expected_head: 'abc1234' }]);
  assert.equal(s.notice, '已推送 main');

  // The service's own 409 (changed inside its lock) is explained, not retried.
  ({ s, api } = await workbench(fakeGit(), 'git'));
  await press(s, '4');
  await press(s, 'P');
  const realPush = api.gitPush;
  api.gitPush = async (e) => (api.calls.push(['push', e]), Promise.reject(new ApiError(409, 'GIT_TARGET_CHANGED', 'changed')));
  await press(s, 'y');
  api.gitPush = realPush;
  assert.equal(api.calls.filter((c) => c[0] === 'push').length, 1);
  assert.equal(s.notice, '分支或提交已变化，未推送，请重新确认');

  // Discard: the file changes state (staged elsewhere) while asked → the confirmation closes.
  ({ s, api } = await workbench(fakeGit(), 'git'));
  await press(s, '4');
  pickFile(s, 'src/watch.ts');
  await press(s, 'u');
  assert.equal(s.panel?.kind, 'confirm');
  api.external({ files: (fs) => fs.map((f) => (f.path === 'src/watch.ts' ? { ...f, index: 'M', working: 'M', staged: true } : f)) });
  await s.refreshGit();
  assert.equal(s.panel, undefined);
  assert.match(s.notice, /src\/watch\.ts 的状态已变化，已取消丢弃/);
  await press(s, 'y');
  assert.equal(last(api, 'discard'), undefined);

  // Write timeouts outlast the service's (120 s / 30 s).
  const src = readFileSync(join(root, 'cli/src/tui/client.ts'), 'utf8');
  assert.match(src, /const indexWrite = 35_000;/);
  assert.match(src, /const longWrite = 125_000;/);
  for (const m of ['gitCommit', 'gitCheckout', 'gitPush']) assert.match(src.slice(src.indexOf(`  ${m}(`)).split('\n  }')[0], /longWrite/, m);
  for (const m of ['gitStage', 'gitUnstage', 'gitDiscard']) assert.match(src.slice(src.indexOf(`  ${m}(`)).split('\n  }')[0], /indexWrite/, m);
  pass('B1: push/discard confirmations close when branch, HEAD or file change; y re-reads status; push sends expected_branch/head; 409 explained; write timeouts 125 s / 35 s');
}

// B2. Clicking a checkbox writes the clicked row, whatever the selection does meanwhile.
{
  const api = fakeGit();
  const held = deferred();
  const gitDiff = api.gitDiff;
  api.gitDiff = (t) => (t.path === 'src/watch.ts' ? held.promise.then(() => gitDiff(t)) : gitDiff(t));
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  const rows = plain(s, 140, 24);
  const watch = find(rows, 'src/watch.ts');
  // Click watch.ts's [ ] while its diff is held; the stage goes out without waiting for it.
  const clicking = s.handle({ kind: 'mouse', action: 'click', col: 3, row: watch.row });
  await settle();
  await press(s, 'k');
  await clicking;
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: ['src/watch.ts'] }]);
  held.resolve();
  await settle();
  // Never a write for whatever row the cursor ended on.
  assert.equal(api.calls.filter((c) => c[0] === 'stage').length, 1);
  pass('B2: checkbox click captures row and paths before any await; the diff preview never delays or retargets the write');
}

// B4. Unstaging a staged rename sends both paths (single file, module group, file tree).
{
  const renamed = (api) =>
    api.external({ files: (fs) => [...fs.filter((f) => f.path !== 'src/scan.ts'), file('src/scan2.ts', { index: 'R', staged: true, orig_path: 'src/scan.ts', modules: [mod('scan', '代码感知')] })] });
  let api = fakeGit();
  renamed(api);
  let { s } = await workbench(api, 'git');
  await press(s, '4');
  pickFile(s, 'src/scan2.ts');
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/scan2.ts', 'src/scan.ts'] }]);
  assert(!s.git.status.files.some((f) => f.path === 'src/scan.ts' && f.index === 'D'), 'no staged deletion left behind');
  // Module group, all staged: the rename's original path is included once.
  api = fakeGit();
  renamed(api);
  api.external({ files: (fs) => fs.map((f) => (f.path === 'src/watch.ts' ? { ...f, index: 'M', working: ' ', staged: true, unstaged: false } : f)) });
  ({ s } = await workbench(api, 'git'));
  await press(s, '4');
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'group' && r.title === '代码感知');
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/scan2.ts', 'src/scan.ts', 'src/watch.ts'] }]);
  // File tree.
  api = fakeGit();
  renamed(api);
  ({ s } = await workbench(api, 'arch'));
  await press(s, 'f');
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'src/scan2.ts');
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/scan2.ts', 'src/scan.ts'] }]);
  // Staging a rename, or unstaging a copy, does not add the original path.
  api = fakeGit();
  api.external({ files: (fs) => [...fs, file('src/copy.ts', { index: 'C', staged: true, orig_path: 'src/api.ts' })] });
  ({ s } = await workbench(api, 'git'));
  await press(s, '4');
  pickFile(s, 'src/copy.ts');
  const paths = await (async () => {
    const real = api.gitUnstage;
    let seen;
    api.gitUnstage = async (t) => ((seen = t.paths), real(t));
    await press(s, 's');
    api.gitUnstage = real;
    return seen;
  })();
  assert.deepEqual(paths, ['src/copy.ts']);
  pass('B4: unstaging an R rename sends [path, orig_path] in Git view, module group and tree; copies and stage are not expanded');
}

// B5. A file keeps its XY while its content changes: a fresh status re-reads its diff.
{
  const api = fakeGit();
  let version = 1;
  const gitDiff = api.gitDiff;
  api.gitDiff = async (t) => (t.path ? { ...(await gitDiff(t)), diff: `@@ -1 +1 @@\n+内容 v${version}` } : gitDiff(t));
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  pickFile(s, 'src/watch.ts');
  await s.handle('down');
  await s.handle('up');
  await settle();
  assert.match(plain(s, 140, 24).join('\n'), /\+内容 v1/);
  version = 2;
  await s.refreshGit();
  await settle();
  assert.match(plain(s, 140, 24).join('\n'), /\+内容 v2/, 'new content after the status refresh');
  // A failed diff is retried on the next look, not cached.
  let fail = true;
  api.gitDiff = async (t) => (fail && t.path ? Promise.reject(new ApiError(500, 'INTERNAL', '读取差异失败')) : { ...(await gitDiff(t)), diff: '+恢复' });
  version = 3;
  await s.refreshGit();
  await settle();
  assert.match(plain(s, 140, 24).join('\n'), /读取差异失败/);
  fail = false;
  await s.handle('down');
  await s.handle('up');
  await settle();
  assert.match(plain(s, 140, 24).join('\n'), /\+恢复/);
  // A late diff from before the refresh never overwrites the newer one.
  const held = deferred();
  api.gitDiff = async (t) => (t.path ? held.promise : gitDiff(t));
  await s.refreshGit();
  await settle();
  api.gitDiff = async (t) => (t.path ? { ...(await gitDiff(t)), diff: '+最新' } : gitDiff(t));
  await s.refreshGit();
  await settle();
  held.resolve({ project_id: 'proj', path: 'src/watch.ts', diff: '+过期', truncated: false, stats: { additions: 1, deletions: 0 } });
  await settle();
  const body = plain(s, 140, 24).join('\n');
  assert.match(body, /\+最新/);
  assert.doesNotMatch(body, /\+过期/);
  // Commit diffs, keyed by full hash, stay cached.
  await press(s, 'l');
  const before = api.calls.filter((c) => c[0] === 'diff' && c[1].commit).length;
  await s.refreshGit();
  await settle();
  assert.equal(api.calls.filter((c) => c[0] === 'diff' && c[1].commit).length, before);
  pass('B5: fresh status invalidates file diff previews; failures retried; late diffs ignored; commit diffs stay cached');
}

// B6. A status read started before a write never overwrites the write's result.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  const held = deferred();
  const real = api.gitStatus;
  const before = await real();
  api.gitStatus = async () => held.promise;
  const reading = s.refreshGit();
  api.gitStatus = real;
  pickFile(s, 'src/watch.ts');
  await press(s, 's');
  assert.equal(s.git.status.staged_count, 3);
  held.resolve(before);
  await reading;
  assert.equal(s.git.status.staged_count, 3, 'old GET discarded');
  // A failed refresh marks the screen out of date and withholds discard and push.
  api.gitStatus = async () => {
    throw new ApiError(503, 'DAEMON_DRAINING', '服务正在重启');
  };
  await s.refreshGit();
  assert(s.gitStale);
  let rows = plain(s, 140, 24);
  assert.match(rows[0], /\(过期\)/);
  assert.match(rows[1], /刷新失败，数据可能过期/);
  pickFile(s, 'src/api.ts');
  rows = plain(s, 140, 24);
  assert.doesNotMatch(rows.at(-1), /u 丢弃|P 推送/);
  await press(s, 'u');
  assert.equal(s.panel, undefined);
  await press(s, 'P');
  assert.equal(s.panel, undefined);
  assert.equal(s.notice, '无法确认 Git 状态，请稍后重试');
  api.gitStatus = real;
  await s.refreshGit();
  assert(!s.gitStale);
  assert.doesNotMatch(plain(s, 140, 24)[0], /过期/);
  pass('B6: writes invalidate in-flight status reads; failed refresh shows (过期) and 刷新失败 and withholds u/P');
}

// B7. A bare repository's worktree entry has no HEAD.
{
  const api = fakeGit();
  const branches = api.gitBranches;
  api.gitBranches = async () => {
    const b = await branches();
    return { ...b, worktrees: [{ path: '/repo.git', branch: null, head: null, current: false }, { path: '/repo', branch: null, head: 'abc1234def', current: true }] };
  };
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'b');
  const body = plain(s, 110, 18).join('\n');
  assert.match(body, /bare 仓库 · 无 HEAD/);
  assert.match(body, /分离 abc1234/);
  frames(s, /工作树/);
  pass('B7: worktree head: null renders as bare 仓库 · 无 HEAD; detached with a hash still shows it');
}

// B8. Tree marks from a two-character porcelain XY, and no stage decisions without a status.
{
  const api = fakeGit();
  api.gitStatus = async () => {
    throw new ApiError(503, 'DAEMON_DRAINING', '服务正在重启');
  };
  api.tree = async () => ({
    project_id: 'proj',
    truncated: false,
    total: 5,
    files: [
      { path: 'n.md', git_status: '??', modules: [] },
      { path: 's.ts', git_status: 'M ', staged: true, unstaged: false, modules: [] },
      { path: 'w.ts', git_status: ' M', staged: false, unstaged: true, modules: [] },
      { path: 'm.ts', git_status: 'MM', staged: true, unstaged: true, modules: [] },
      { path: 'r.ts', git_status: 'R ', staged: true, unstaged: false, modules: [] },
    ],
  });
  const { s } = await workbench(api, 'arch');
  await press(s, 'f');
  const marks = Object.fromEntries(s.treeList.filter((r) => r.kind === 'file').map((r) => [r.file.path, r.file]));
  const { treeMark } = await import('../cli/dist/cli/tui/git.js');
  assert.deepEqual(['n.md', 's.ts', 'w.ts', 'm.ts', 'r.ts'].map((p) => treeMark(marks[p])), ['?', '●', 'M', 'M', '●']);
  // Without the status fields, XY alone decides.
  assert.deepEqual(['??', 'M ', ' M', 'MM', 'R '].map((git_status) => treeMark({ path: 'x', git_status, modules: [] })), ['?', '●', 'M', 'M', '●']);
  assert.match(plain(s, 120, 24).join('\n'), /\? n\.md/);
  s.panel.index = s.treeList.findIndex((r) => r.kind === 'file' && r.file.path === 'n.md');
  await press(s, 's');
  assert.equal(s.notice, '正在刷新 Git 状态，请稍后再试');
  assert.equal(last(api, 'stage'), undefined);
  pass('B8: treeMark reads two-character XY (?? M  M MM R ); s without a fresh status says it is refreshing, never 没有改动');
}

// B9. 110×18 commit box: a long message keeps its last line and cursor in view.
{
  const api = fakeGit();
  api.external({ files: (fs) => Array.from({ length: 15 }, (_, i) => file(`src/f${i}.ts`, { index: 'M', staged: true })) });
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'c');
  await s.handle({ text: 'x'.repeat(210), paste: true });
  await s.handle({ text: 'typed-end' });
  for (const [w, h] of [[110, 18], [80, 14], [60, 12], [56, 9]]) {
    const rows = plain(s, w, h);
    // The message may wrap anywhere: join the box's inner text and look for its end + cursor.
    const { box } = s.modal;
    const inner = rows.slice(box.y + 1, box.y + box.height - 1).map((r) => r.slice(box.x + 2, box.x + box.width - 2).trimEnd());
    assert.match(inner.join(''), /typed-end▏/, `${w}x${h}: end and cursor visible\n${rows.join('\n')}`);
    bounds(render(s, w, h, true), w, h);
  }
  assert.match(plain(s, 110, 18).join('\n'), /Enter 提交 · Esc 取消/);
  assert.equal(s.maxScroll, 0, 'the box never pages the editor away');
  await press(s, 'backspace');
  assert.match(plain(s, 110, 18).join('\n'), /typed-en▏/);
  await press(s, 'enter');
  assert.equal(last(api, 'commit')[1], 'x'.repeat(210) + 'typed-en');
  pass('B9: commit box reserves the input and cursor first (110×18 and smaller); staged list uses the rest');
}

// Small fixes: 404 wording, checkout reply, narrow sub-tabs.
{
  const api = fakeGit();
  api.gitDiff = async (t) => {
    if (t.commit) throw new ApiError(404, 'NOT_FOUND', 'Unknown commit');
    return { project_id: 'proj', path: t.path, diff: '', truncated: false, stats: { additions: 0, deletions: 0 } };
  };
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'l');
  const body = plain(s, 140, 20).join('\n');
  assert.match(body, /Unknown commit/);
  assert.doesNotMatch(body, /暂不支持/);
  // Only a missing route means an older service.
  const old = new State(snapshot(), { ...fakeGit(), gitStatus: async () => Promise.reject(new ApiError(404, 'NOT_FOUND', 'Not found: GET /api/git/status')) }, 'git');
  await press(old, '4');
  assert.match(plain(old, 120, 16).join('\n'), /暂不支持 Git 工作台/);
  // Checkout: the branch comes from status.branch.
  await press(s, 'b');
  await press(s, 'j');
  await press(s, 'enter');
  assert.equal(s.git.status.branch, 'feat/tree');
  // Sub-tabs never overrun narrow widths.
  for (let w = 1; w <= 40; w++) {
    const rows = render(s, w, 10, true);
    for (const row of rows) assert(displayWidth(row) <= w, `${w}: ${stripAnsi(row)}`);
  }
  pass('404 for a real commit keeps its message (only Not found: <route> means unsupported); checkout reads status.branch; sub-tabs fit 1..40 cols');
}

// L1. Lazygit layout, tall (140×32): status + files + branches + commits on the left, one preview on the right.
{
  const { s, api } = await workbench(fakeGit(), 'arch');
  await press(s, '4');
  // Entering loads status, branches and the log together.
  // Counted from this entry only (workbench() already read status once).
  for (const kind of ['status', 'branches', 'log'])
    assert.equal(api.calls.filter((c) => c[0] === kind).length - (kind === 'status' ? 1 : 0), 1, `${kind} read once on entry`);
  const rows = plain(s, 140, 32);
  const text = rows.join('\n');
  bounds(render(s, 140, 32, true), 140, 32);
  // Panel titles never reuse the top bar's 1–4: real keys (b, l) or none.
  for (const title of ['╭─状态─', '╭─文件 · 变更─', '╭─[b]─本地分支─', '╭─[l]─提交历史─', '╭─未暂存改动 · J/K 滚动─'])
    assert(text.includes(title), `${title}\n${text}`);
  assert.match(text, /│● 演示项目 → main ↑1 ✎3 ●2/);
  assert.match(text, /│\* main ✓/);
  assert.match(text, /│○ c0ffee0 改进代码感知 \[代码感知\] +2 小时前│/);
  // Each list ends in a `N of M` counter; the files counter follows the selection.
  assert.match(text, /─2 of 7─╯/);
  assert.match(text, /─1 of 2─╯/);
  // The left column is about 38% wide, within 30..54; both columns are rounded boxes.
  const files = s.git.panels.find((p) => p.tab === 'changes');
  assert(files.width >= 30 && files.width <= 54, `left width ${files.width}`);
  assert.equal(s.git.pane.x, files.width);
  // Body = rows minus the top bar, the context strip and the footer.
  assert.equal(s.git.pane.height, 32 - 3);
  // Focus: bright green border on the focused panel, grey on the others.
  const colored = render(s, 140, 32, true);
  const at = (p) => colored[p.y];
  assert(at(files).startsWith('\x1b[1;32m╭'), JSON.stringify(at(files).slice(0, 20)));
  const branches = s.git.panels.find((p) => p.tab === 'branches');
  assert(at(branches).startsWith('\x1b[90m╭'), JSON.stringify(at(branches).slice(0, 20)));
  // The selected row is a bright bar; other panels mark their current row in reverse.
  assert(colored.some((r) => r.includes('\x1b[1;97;44m[◐] M src/api.ts')), 'focused selection bar');
  assert(colored.some((r) => r.includes('\x1b[7m* main ✓')), 'unfocused current row in reverse');
  // Tab moves the focus; the border colors follow.
  await press(s, 'tab');
  const after = render(s, 140, 32, true);
  assert(after[s.git.panels.find((p) => p.tab === 'branches').y].startsWith('\x1b[1;32m╭'));
  assert.match(stripAnsi(after.join('\n')), /╭─分支与工作树─/);
  await press(s, 'tab');
  assert.match(plain(s, 140, 32).join('\n'), /╭─提交详情─/);
  pass('L1 140×32: 状态 / 文件 · 变更 / [b] 本地分支 / [l] 提交历史 + read-only preview, rounded boxes, N of M counters, focus colors, one read each on entry');
}

// L2. Short screen (120×18, tmux bottom pane): no status box; the focused panel gets the room,
// the other two keep 3 rows (top, current row, counter) and stay clickable.
{
  const { s } = await workbench(fakeGit(), 'arch');
  await press(s, '4');
  const rows = plain(s, 120, 18);
  const text = rows.join('\n');
  bounds(render(s, 120, 18, true), 120, 18);
  assert(!text.includes('╭─状态─'), 'no status box under 20 rows');
  const p = Object.fromEntries(s.git.panels.map((x) => [x.tab, x]));
  assert.equal(p.branches.height, 3);
  assert.equal(p.log.height, 3);
  // 18 rows leave a 15-row body: 9 for the focused panel, 3 + 3 for the others.
  assert.equal(p.changes.height, 15 - 6);
  assert.equal(p.changes.y + p.changes.height + p.branches.height + p.log.height, 2 + 15);
  assert.match(rows[p.branches.y + 1], /│\* main ✓/);
  assert.match(rows[p.log.y + 1], /│○ c0ffee0 /);
  // Focusing the log gives it the room instead.
  await click(s, p.log.x + 3, p.log.y);
  assert.equal(s.git.tab, 'log');
  render(s, 120, 18);
  const q = Object.fromEntries(s.git.panels.map((x) => [x.tab, x]));
  assert.equal(q.log.height, 9);
  assert.equal(q.changes.height, 3);
  // Between 11 and 19 rows the layout keeps both columns; under 11 it stacks.
  // Body heights: 14 rows → 11 (two columns), 13 rows → 10 (single column).
  for (const h of [14, 17, 22]) {
    render(s, 120, h);
    assert.equal(s.git.panels.length, 3, `${h}: three panels`);
    bounds(render(s, 120, h, true), 120, h);
  }
  render(s, 120, 13);
  assert.equal(s.git.panels.length, 1, '10-row body: single column');
  pass('L2 120×18 accordion: no status box, focused panel 9 rows, others 3 rows each, click on a frame refocuses');
}

// L3. A clean working tree still shows branches and commits; the preview has an overview.
{
  const api = fakeGit();
  api.external({ files: () => [] });
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  for (const [w, h] of [[140, 32], [140, 28], [120, 18]]) {
    const text = plain(s, w, h).join('\n');
    assert.match(text, /│✓ 工作区干净/, `${w}x${h}`);
    assert.match(text, /\* main ✓/, `${w}x${h} branches`);
    assert.match(text, /c0ffee0 改进代码感知/, `${w}x${h} commits`);
    assert.match(text, /╭─提交详情─/, `${w}x${h}`);
    assert.match(text, /工作区干净，没有未提交的改动/, `${w}x${h}`);
    assert.match(text, /最新提交 c0ffee0 改进代码感知/, `${w}x${h}`);
  }
  // Moving to a branch or commit shows its own details at once.
  await press(s, 'b');
  assert.match(plain(s, 140, 28).join('\n'), /╭─分支与工作树─[\s\S]*工作树 \(2\)/);
  await press(s, 'l');
  assert.match(plain(s, 140, 28).join('\n'), /\+提交后/);
  pass('L3 clean tree: ✓ 工作区干净 in the files box, branches and commits stay visible, overview then branch / commit details');
}

// L4. Mouse: clicks focus across panels and select the row; the wheel scrolls the panel under it.
{
  const api = fakeGit();
  const many = Array.from({ length: 30 }, (_, i) => ({ hash: `h${i}`.padEnd(10, '0'), short_hash: `h${String(i).padStart(6, '0')}`, subject: `提交 ${i}`, author: 'Dev', relative_time: `${i} 天前`, files: [], modules: [] }));
  api.gitLog = async (limit) => (api.calls.push(['log', limit]), { project_id: 'proj', is_git: true, commits: many });
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  let rows = plain(s, 140, 32);
  // Click a branch row while files are focused: focus moves and that row is selected.
  const branchRow = s.git.rows.find((r) => r.tab === 'branches' && r.index === 1);
  await click(s, branchRow.x + 4, branchRow.y);
  assert.equal(s.git.tab, 'branches');
  assert.equal(s.git.index.branches, 1);
  assert.match(plain(s, 140, 32).join('\n'), /feat\/tree/);
  // Clicking the selected row again acts like Enter (checkout). Focus resized the panel: re-read its rows.
  render(s, 140, 32);
  const again = s.git.rows.find((r) => r.tab === 'branches' && r.index === 1);
  await click(s, again.x + 4, again.y);
  assert.deepEqual(last(api, 'checkout'), ['checkout', 'feat/tree']);
  // Click a commit row: focus and selection in one step, its diff on the right.
  rows = plain(s, 140, 32);
  const commit = s.git.rows.find((r) => r.tab === 'log' && r.index === 2);
  await click(s, commit.x + 3, commit.y);
  assert.equal(s.git.tab, 'log');
  assert.equal(s.git.index.log, 2);
  assert.deepEqual(last(api, 'diff'), ['diff', { commit: many[2].hash }]);
  // Click a file box frame: focus goes back to files.
  render(s, 140, 32);
  const filesBox = s.git.panels.find((p) => p.tab === 'changes');
  await click(s, filesBox.x + 1, filesBox.y);
  assert.equal(s.git.tab, 'changes');
  // A checkbox in an unfocused panel still stages that file directly.
  await press(s, 'b');
  render(s, 140, 32);
  // The unfocused files box is shorter: take any visible file row with working-tree changes.
  const visible = s.git.rows.find((r) => r.tab === 'changes' && r.check && (s.gitChanges[r.index]?.file?.unstaged || s.gitChanges[r.index]?.file?.untracked));
  assert(visible, 'a stageable file row is visible in the unfocused files box');
  const path = s.gitChanges[visible.index].file.path;
  await click(s, visible.check.x + 1, visible.check.y);
  assert.deepEqual(last(api, 'stage'), ['stage', { paths: [path] }]);
  assert.equal(s.git.tab, 'changes');
  // Wheel over the unfocused commits panel scrolls that panel only.
  render(s, 140, 32);
  const log = s.git.panels.find((p) => p.tab === 'log');
  const focusBefore = s.git.tab, selBefore = s.git.index.log, filesSel = s.git.index.changes;
  await wheel(s, log.x + 3, log.y + 2);
  await wheel(s, log.x + 3, log.y + 2);
  render(s, 140, 32);
  assert.equal(s.git.listScroll.log, 2, 'commits panel scrolled by itself');
  assert.equal(s.git.tab, focusBefore);
  assert.equal(s.git.index.log, selBefore);
  assert.equal(s.git.index.changes, filesSel);
  assert.match(plain(s, 140, 32)[log.y + 1], /h000002/);
  // Wheel over the preview scrolls the diff; over the focused panel it moves the selection.
  const pane = s.git.pane;
  const diffBefore = s.git.diffScroll;
  await wheel(s, pane.x + 5, pane.y + 5);
  assert.equal(s.git.diffScroll, diffBefore + 3);
  const files = s.git.panels.find((p) => p.tab === 'changes');
  await wheel(s, files.x + 3, files.y + 2);
  assert.notEqual(s.git.index.changes, filesSel);
  // Keyboard is unchanged: Tab cycles, b / l jump, j / k select, J / K scroll the diff.
  await press(s, 'tab');
  assert.equal(s.git.tab, 'branches');
  await press(s, 'l');
  assert.equal(s.git.tab, 'log');
  await press(s, 'j');
  assert.equal(s.git.index.log, selBefore + 1);
  render(s, 140, 32);
  // A commit diff long enough to scroll: J moves it by exactly 3.
  assert(s.git.diffMax > 3 || (api.gitDiff = async (t) => ({ project_id: 'proj', commit: t.commit, path: '', truncated: false, has_changes: true, stats: { additions: 40, deletions: 0 }, diff: '@@ -0,0 +1,40 @@\n' + Array.from({ length: 40 }, (_, i) => `+l${i}`).join('\n') })));
  if (s.git.diffMax <= 3) {
    s.git.preview = undefined;
    await press(s, 'k');
    await press(s, 'j');
    render(s, 140, 32);
  }
  assert(s.git.diffMax > 3, `diffMax ${s.git.diffMax}`);
  const d = s.git.diffScroll;
  await press(s, 'J');
  assert.equal(s.git.diffScroll, d + 3);
  pass('L4 mouse: row click focuses its panel and selects it, again = Enter, frame click focuses, checkbox stages, wheel scrolls the panel / preview under it');
}

// L5. Rich diff: gold file header with a rule, cyan @@, tinted -/+ lines and word highlights.
{
  const api = fakeGit();
  const diff = [
    'diff --git a/src/api.ts b/src/api.ts',
    'index 1111111..2222222 100644',
    '--- a/src/api.ts',
    '+++ b/src/api.ts',
    '@@ -1,4 +1,5 @@ func main',
    ' func main() {',
    '-  http.HandleFunc("/", handleIndex)',
    '+  http.HandleFunc("/", logged(handleIndex))',
    '   log.Fatal(listen())',
    '+// 中文注释：记录每一次请求的方法和路径，以便排查问题',
    '-old\x1b[31mred\x1b[0m',
    ' }',
  ].join('\n');
  api.gitDiff = async (t) => ({ project_id: 'proj', path: t.path, staged: t.staged, has_changes: true, truncated: false, diff, stats: { additions: 2, deletions: 2 } });
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  const colored = render(s, 140, 32, true);
  const all = colored.join('\n');
  assert(all.includes('\x1b[1;33msrc/api.ts'), 'gold file header');
  assert(/\x1b\[1;33msrc\/api\.ts\x1b\[0m \x1b\[33m─{10,}/.test(all), 'gold rule after the file header');
  assert(all.includes('\x1b[36m@@ -1,4 +1,5 @@ func main'), 'cyan hunk header');
  assert(!stripAnsi(all).includes('index 1111111'), 'git bookkeeping lines hidden');
  // Paired -/+ lines: whole line tinted, the changed part brighter.
  assert(all.includes('\x1b[37;48;5;52m-  http.HandleFunc("/", '), 'removed line base');
  assert(all.includes('\x1b[37;48;5;22m+  http.HandleFunc("/", \x1b[0m\x1b[1;97;48;5;28mlogged(handleIndex)\x1b[0m\x1b[37;48;5;22m)'), 'word highlight on +');
  // The tint fills the rest of the row too.
  assert(/\x1b\[37;48;5;22m +\x1b\[0m\x1b\[90m│/.test(all), 'added line background to the edge');
  // Project escape codes are text, never terminal control.
  assert(!all.includes('\x1b[31mred'), 'no injected SGR');
  assert(stripAnsi(all).includes('-oldred'), 'escape sequence stripped by clean()');
  // CJK lines wrap inside the box and keep their tint; borders never move.
  const plainRows = colored.map(stripAnsi);
  for (const [i, row] of plainRows.entries()) {
    assert(displayWidth(row) <= 140, `row ${i}`);
    if (i >= 2 && i < 31) assert.match(row, /│$|╮$|╯$/, `right border on row ${i}: ${row}`);
  }
  assert(plainRows.some((r) => r.includes('+// 中文注释')), 'CJK diff line shown');
  // Narrow box: a long CJK line wraps to several rows, all tinted, all inside the frame.
  const narrow = render(s, 76, 30, true);
  // The long CJK line wraps; every row it covers keeps the added-line tint to the border.
  const cjk = narrow.filter((r) => /中文注释|记录每一次|方法和路径|排查问题/.test(stripAnsi(r)));
  assert(cjk.length >= 2, `wrapped CJK rows: ${cjk.length}`);
  // The last cell inside the preview border carries the added-line tone on every wrapped row.
  for (const r of cjk) {
    const parts = r.split(/(\x1b\[[0-9;]*m)/);
    let tone = '', lastTone = '';
    // Walk to the final │ (the preview's right border) and remember the tone of the cell before it.
    const end = r.lastIndexOf('│');
    let pos = 0;
    for (const p of parts) {
      if (p.startsWith('\x1b[')) {
        tone = p;
        pos += p.length;
        continue;
      }
      for (const ch of p) {
        if (pos >= end) break;
        if (ch !== '│') lastTone = tone;
        pos += ch.length;
      }
    }
    assert.equal(lastTone, '\x1b[37;48;5;22m', `tint reaches the border: ${JSON.stringify(r.slice(-80))}`);
  }
  for (const r of narrow) assert(displayWidth(stripAnsi(r)) <= 76);
  // Without color: plain text only.
  const mono = render(s, 140, 32, false).join('\n');
  assert(!/\x1b/.test(mono), 'no ANSI without color');
  assert.match(mono, /src\/api\.ts ─+│/);
  pass('L5 rich diff: gold header + rule, cyan @@, dark red / green lines, bright word highlights, injected escapes as text, CJK in frame, no ANSI without color');
}

// L6. Every width 1..160 at several heights: within bounds, plain and colored, all four tabs.
{
  const { s } = await workbench(fakeGit(), 'arch');
  await press(s, '4');
  // A CJK project name and paths with wide characters.
  s.data.project_name = '演示项目名称很长的中文工程';
  for (const tab of ['changes', 'branches', 'log']) {
    if (s.git.tab !== tab) await press(s, tab === 'branches' ? 'b' : tab === 'log' ? 'l' : 'tab');
    for (const h of [6, 10, 11, 18, 20, 32])
      for (let w = 1; w <= 160; w++)
        for (const color of [false, true]) {
          const rows = render(s, w, h, color);
          assert.equal(rows.length, h);
          for (const row of rows) {
            assert(displayWidth(row) <= w, `${tab} ${w}x${h} color=${color}: ${stripAnsi(row)}`);
            assert.doesNotMatch(stripAnsi(row), banned);
          }
        }
  }
  pass('L6 1..160 cols × 6 heights × 3 panels, plain and colored: every row within the width, CJK names never break the frames');
}

// ---- T-1230-07 regressions -------------------------------------------------------------------
/** Replaces api[name] with a gate: every call parks until the test releases it. */
function gate(api, name) {
  const real = api[name];
  const waiting = [];
  api[name] = (...args) => {
    const d = deferred();
    waiting.push({ args, d, run: () => real(...args).then(d.resolve, d.reject) });
    return d.promise;
  };
  return {
    waiting,
    release: async (i = 0) => (waiting.splice(i, 1)[0].run(), settle()),
    fail: async (i = 0, e = new ApiError(503, 'OFFLINE', 'offline')) => (waiting.splice(i, 1)[0].d.reject(e), settle()),
    restore: () => (api[name] = real),
  };
}

// P0-1. richDiff walks hunks with a state machine: no body line is ever taken for a header,
// and every iteration makes progress. Run in a child process so a hang fails within seconds.
{
  const { spawnSync } = await import('node:child_process');
  const probe = `
    const { richDiff } = await import(${JSON.stringify(join(root, 'cli/dist/cli/tui/gitView.js'))});
    const cases = {
      dashLine: 'diff --git a/x.md b/x.md\\nindex 1..2 100644\\n--- a/x.md\\n+++ b/x.md\\n@@ -1,2 +1 @@\\n----\\n Title',
      bare: ['@@ -1 +0,0 @@\\n---', '@@ -1 +0,0 @@\\n----', '@@ -1 +0,0 @@\\n---x', '@@ -1 +0,0 @@\\n-abc'].join('\\n'),
      sql: 'diff --git a/q.sql b/q.sql\\n--- a/q.sql\\n+++ b/q.sql\\n@@ -1 +1 @@\\n--- comment\\n+++ comment',
      plus: '@@ -1 +1,2 @@\\n x\\n++++',
      multi: 'diff --git a/foo b/bar.ts b/foo b/bar.ts\\n--- a/foo b/bar.ts\\n+++ b/foo b/bar.ts\\n@@ -1 +1 @@\\n-a\\n+b\\ndiff --git a/foo b/foo\\n--- a/foo\\n+++ b/foo\\n@@ -1 +1 @@\\n-c\\n+d',
      equal: 'diff --git a/foo b/bar.ts b/foo b/bar.ts\\n@@ -1 +1 @@\\n-a\\n+b',
      unknown: 'diff --git a/one b/two x\\n@@ -1 +1 @@\\n-a\\n+b',
      quoted: 'diff --git "a/q x" "b/q x"\\n@@ -1 +1 @@\\n-a\\n+b',
      truncated: '@@ -1,5 +1,5 @@\\n a\\n-b\\n+c\\n d',
    };
    const out = {};
    for (const [k, v] of Object.entries(cases))
      out[k] = richDiff(v, k === 'multi' ? ['foo b/bar.ts', 'foo'] : []).map((r) => [r.segs.map((x) => x.text).join(''), r.fill ?? r.segs[0]?.tone ?? '']);
    console.log(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { timeout: 5000, encoding: 'utf8' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const r = JSON.parse(run.stdout);
  const del = '37;48;5;52', add = '37;48;5;22';
  assert.deepEqual(r.dashLine, [['x.md ', '1;33'], ['@@ -1,2 +1 @@', '36'], ['----', del], [' Title', '']]);
  assert.deepEqual(r.bare.filter(([, t]) => t === del).map(([x]) => x), ['---', '----', '---x', '-abc']);
  assert.deepEqual(r.sql.slice(1), [['@@ -1 +1 @@', '36'], ['--- comment', del], ['+++ comment', add]]);
  assert.deepEqual(r.plus, [['@@ -1 +1,2 @@', '36'], [' x', ''], ['++++', add]]);
  // Paths containing " b/": known paths win; without them the header is shown as written.
  assert.deepEqual(r.multi.filter(([, t]) => t === '1;33').map(([x]) => x), ['foo b/bar.ts ', 'foo ']);
  assert.deepEqual(r.multi.filter(([, t]) => t === del || t === add).map(([x]) => x), ['-a', '+b', '-c', '+d']);
  // The service diffs with --no-renames, so both halves name the same path: equal halves split exactly.
  assert.equal(r.equal[0][0], 'foo b/bar.ts ');
  // Halves that do not match are never guessed at: the header is shown as Git wrote it.
  assert.equal(r.unknown[0][0], 'a/one b/two x ');
  assert.equal(r.quoted[0][0], '"a/q x" "b/q x" ');
  assert.deepEqual(r.truncated.map(([x]) => x), ['@@ -1,5 +1,5 @@', ' a', '-b', '+c', ' d']);
  // The same lines through the workbench: shown in the preview, tinted, within bounds.
  const api = fakeGit();
  api.gitDiff = async (t) => ({ project_id: 'proj', path: t.path, staged: t.staged, has_changes: true, truncated: true, diff: 'diff --git a/src/api.ts b/src/api.ts\n--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1,3 +1,2 @@\n----\n--- comment\n+++ comment', stats: { additions: 1, deletions: 2 } });
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  const text = plain(s, 120, 24).join('\n');
  for (const l of ['│----', '│--- comment', '│+++ comment', '差异已截短']) assert(text.includes(l), `${l}\n${text}`);
  bounds(render(s, 120, 24, true), 120, 24);
  pass('P0-1 richDiff: ---- / -- comment / +++ / multi-file / " b/" paths / truncated tail all shown and tinted, no hang (child process, 5 s)');
}

// P0-2. A click acts on what was drawn. If the list changed since (new file, reorder, file
// turned into a group header), nothing is written and the user is asked to click again.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  await press(s, 'b');
  render(s, 120, 18);
  const drawn = s.git.rows.find((r) => r.tab === 'changes' && r.check);
  const drawnPath = s.gitChanges[drawn.index].file.path;
  // Another terminal adds A.ts under the same module; a status read lands, the screen does not redraw.
  api.external({ files: (fs) => [file('A.ts', { working: 'M', unstaged: true, modules: [mod('api', '接口层')] }), ...fs] });
  await s.refreshGit();
  assert.notEqual(s.gitChanges[drawn.index]?.file?.path, drawnPath, 'the row index now holds another entry');
  const before = api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length;
  await click(s, drawn.check.x + 1, drawn.check.y);
  assert.equal(api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length, before, 'stale checkbox: 0 writes');
  assert.match(s.notice, /列表已更新，请重新点击/);
  // Same in the focused panel, and for a plain row click (no Enter on a different target).
  await press(s, 'tab');
  await press(s, 'tab');
  render(s, 120, 18);
  const rowA = s.git.rows.find((r) => r.tab === 'changes' && s.gitChanges[r.index]?.kind === 'file');
  api.external({ files: (fs) => fs.filter((f) => f.path !== 'A.ts') });
  await s.refreshGit();
  await click(s, rowA.check.x + 1, rowA.check.y);
  assert.equal(api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length, before, 'focused stale checkbox: 0 writes');
  // A file row whose index is now a group header: refused, never a whole-group write.
  // One module with a/b/c (rows: group, a, b, c); the drawn row is index 2 (b). Then b and c
  // move to another module, so index 2 becomes that module's group header.
  const abc = (m) => ['a', 'b', 'c'].map((n) => file(`src/${n}.ts`, { working: 'M', unstaged: true, modules: [mod(m[n], m[n] === 'api' ? '接口层' : '代码感知')] }));
  api.external({ files: () => abc({ a: 'api', b: 'api', c: 'api' }) });
  await s.refreshGit();
  render(s, 120, 18);
  const fileRow = s.git.rows.find((r) => r.tab === 'changes' && r.index === 2);
  assert.equal(s.gitChanges[2].kind, 'file');
  assert.equal(s.gitChanges[2].file.path, 'src/b.ts');
  assert(fileRow?.check, 'index 2 drawn with a checkbox');
  api.external({ files: () => abc({ a: 'api', b: 'scan', c: 'scan' }) });
  await s.refreshGit();
  assert.equal(s.gitChanges[2].kind, 'group', 'index 2 is now a group header');
  const groupWrites = api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length;
  await click(s, fileRow.check.x + 1, fileRow.check.y);
  assert.equal(api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length, groupWrites, 'file→group: 0 writes');
  assert.match(s.notice, /列表已更新/);
  // After a redraw the same click works.
  render(s, 120, 18);
  const fresh = s.git.rows.find((r) => r.tab === 'changes' && r.check && s.gitChanges[r.index].file.unstaged);
  const stagesBefore = api.calls.filter((c) => c[0] === 'stage').length;
  await click(s, fresh.check.x + 1, fresh.check.y);
  assert.equal(api.calls.filter((c) => c[0] === 'stage').length, stagesBefore + 1, 'fresh click writes once');
  // Branches: a row drawn as main@abc is refused once its HEAD moved; Enter needs the same target.
  await press(s, 'b');
  render(s, 120, 18);
  const branchRow = s.git.rows.find((r) => r.tab === 'branches' && r.index === 1);
  await click(s, branchRow.x + 3, branchRow.y);
  assert.equal(s.git.index.branches, 1);
  s.git.branches = { ...s.git.branches, branches: s.git.branches.branches.map((b, i) => (i === 1 ? { ...b, head: 'f00f00f' } : b)) };
  s.git.epoch++;
  await click(s, branchRow.x + 3, branchRow.y);
  assert.equal(last(api, 'checkout'), undefined, 'Enter on a moved branch: 0 checkouts');
  assert.match(s.notice, /列表已更新/);
  pass('P0-2 stale hit areas: new file / removal / file→group / moved branch HEAD → 0 writes and a retry hint; fresh redraw writes once');
}

// P0-3. A discard or push confirmation is only executed on the reply of its own, latest read.
{
  for (const action of ['discard', 'push']) {
    const api = fakeGit();
    const { s } = await workbench(api, 'git');
    await press(s, '4');
    if (action === 'discard') {
      s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/api.ts');
      await press(s, 'u');
    } else await press(s, 'P');
    assert.equal(s.panel?.kind, 'confirm');
    // The branch moves; y starts read A, a background refresh starts read B.
    api.external({ branch: 'feat/tree', head: 'def5678' });
    const g = gate(api, 'gitStatus');
    const y = s.handle({ text: 'y' });
    await settle();
    // A repeated y while A runs does nothing.
    await s.handle({ text: 'y' });
    const b = s.refreshGit();
    await settle();
    assert.equal(g.waiting.length, 2, 'A and B in flight');
    // A returns first (with the moved branch); B is still pending.
    await g.release(0);
    await y;
    assert.equal(api.calls.filter((c) => c[0] === action).length, 0, `${action}: A lost ownership → 0 writes`);
    assert.notEqual(s.panel?.kind, 'confirm');
    assert.match(s.notice, /已取消，请重新确认/);
    await g.release(0);
    await b;
    g.restore();
    // Request failure: cancelled, nothing written.
    if (action === 'discard') {
      s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/api.ts');
      await press(s, 'u');
    } else await press(s, 'P');
    const f = gate(api, 'gitStatus');
    const y2 = s.handle({ text: 'y' });
    await settle();
    await f.fail(0);
    await y2;
    f.restore();
    assert.equal(api.calls.filter((c) => c[0] === action).length, 0, `${action}: failed read → 0 writes`);
    assert.match(s.notice, /无法确认 Git 状态/);
  }
  pass('P0-3 confirmations: out-of-order A/B reads, repeated y and failed reads → 0 stale discard / push');
}

// P1-2. Rounds: entering starts status, branches and log together; older replies, replies after
// leaving the workbench, and duplicate reads of the same round never touch the screen.
{
  const api = fakeGit();
  const s = new State(snapshot(), api, 'arch');
  s.connected = true;
  const gs = gate(api, 'gitStatus'), gb = gate(api, 'gitBranches'), gl = gate(api, 'gitLog');
  const enter = s.handle({ text: '4' });
  await settle();
  // All three are in flight before any is released.
  assert.deepEqual([gs.waiting.length, gb.waiting.length, gl.waiting.length], [1, 1, 1], 'concurrent start');
  // b / l during the first round share its reads (they wait on them, so do not await yet).
  const keyB = s.handle({ text: 'b' });
  const keyL = s.handle({ text: 'l' });
  await settle();
  assert.deepEqual([gb.waiting.length, gl.waiting.length], [1, 1], 'same-round reads merged');
  // Release in reverse order; each lands as it comes.
  await gl.release();
  await gb.release();
  await gs.release();
  // Preview reads started by b / l are not gated.
  await Promise.all([enter, keyB, keyL]);
  assert.match(plain(s, 140, 28).join('\n'), /\* main ✓/);
  // A write starts a new round; the old (still pending) reads may not overwrite its results.
  gb.restore();
  gl.restore();
  gs.restore();
  // Old round: hold a branches read, then leave the workbench, then release it.
  const gb2 = gate(api, 'gitBranches');
  const gd = gate(api, 'gitDiff');
  const again = s.handle({ text: '4' });
  await settle();
  await s.handle({ text: '2' });
  assert.equal(s.view, 'journey');
  api.external({ branch: 'zzz' });
  const diffsBefore = api.calls.filter((c) => c[0] === 'diff').length;
  while (gb2.waiting.length) await gb2.release();
  while (gd.waiting.length) await gd.release();
  await again;
  await settle();
  assert.equal(api.calls.filter((c) => c[0] === 'diff').length, diffsBefore, 'no preview read after leaving');
  assert.notEqual(s.git.branches.current, 'zzz', 'reply after leaving ignored');
  gb2.restore();
  gd.restore();
  // Old success after a newer one: the newer list stays.
  api.external({ branch: 'main' });
  await press(s, '4');
  const gb3 = gate(api, 'gitBranches');
  const stale = s.handle({ text: '4' });
  await settle();
  const old = gb3.waiting.shift();
  api.external({ branch: 'feat/tree' });
  // A newer round starts its own read; release it before awaiting the key that waits on it.
  const newer = s.handle({ text: '4' });
  await settle();
  // Re-entering may queue more than one newer read (entry and the status change): release them all.
  while (gb3.waiting.length) await gb3.release();
  await newer;
  assert.equal(s.git.branches.current, 'feat/tree');
  api.external({ branch: 'main' });
  old.run();
  await old.d.promise.catch(() => {});
  await settle();
  await stale;
  assert.equal(s.git.branches.current, 'feat/tree', 'older reply never overwrites the newer list');
  gb3.restore();
  pass('P1-2 rounds: status/branches/log start together, b/l reuse in-flight reads, late replies after leaving or after a newer read are dropped, no preview after leaving');
}

// P1-3. Branch or HEAD moved under cached lists: they are refreshed; a failed refresh shows
// (过期) and blocks checkout from the stale list.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  const branchReads = api.calls.filter((c) => c[0] === 'branches').length;
  api.external({ branch: 'feat/tree', head: 'def5678' });
  await s.refreshGit();
  await settle();
  assert(api.calls.filter((c) => c[0] === 'branches').length > branchReads, 'moved HEAD refreshes branches');
  await press(s, 'b');
  assert.match(plain(s, 140, 28).join('\n'), /\* feat\/tree/);
  // Now the refresh fails: the old list stays, marked (过期), and Enter does not check out.
  api.gitBranches = async () => {
    throw new ApiError(503, 'OFFLINE', 'offline branch');
  };
  api.external({ branch: 'main', head: 'abc1234' });
  await s.refreshGit();
  await settle();
  const text = plain(s, 140, 28).join('\n');
  assert.match(text, /\[b\]─本地分支 \(过期\)/, text);
  assert.match(plain(s, 140, 28)[1], /列表可能已过期/);
  s.git.index.branches = 1;
  await press(s, 'enter');
  assert.equal(last(api, 'checkout'), undefined, 'no checkout from a stale list');
  assert.match(s.notice, /分支列表可能已过期/);
  pass('P1-3 moved branch/HEAD refreshes branches and log; failed refresh keeps the old list marked (过期) and refuses checkout');
}

// P1-4. Checkboxes are buttons only when fully drawn; a stale status blocks every write.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  for (let w = 3; w <= 14; w++) {
    const rows = plain(s, w, 18);
    for (const r of s.git.rows.filter((x) => x.check)) {
      const text = [...rows[r.y]].join('');
      // The three cells of the hit area show a whole [ ], [●] or [◐].
      let x = 0, cells = '';
      for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)) {
        if (x >= r.check.x && x < r.check.x + 3) cells += segment;
        x += displayWidth(segment);
      }
      assert.match(cells, /^\[[ ●◐]\]$/, `${w}: check at ${r.check.x} shows ${JSON.stringify(cells)} in ${text}`);
    }
  }
  // 7 cols: the box does not fit next to a readable path, so nothing is clickable.
  render(s, 7, 18);
  assert(!s.git.rows.some((r) => r.check), '7 cols: no checkbox hit areas');
  // Line counts give way before the path at narrow widths.
  assert.doesNotMatch(plain(s, 20, 18).join('\n'), /\+2 -2/);
  // 76×18 with branches focused: a failed status shows in the context strip, and no write starts.
  await press(s, 'b');
  api.gitStatus = async () => {
    throw new ApiError(503, 'OFFLINE', 'offline');
  };
  await s.refreshGit();
  const rows = plain(s, 76, 18);
  assert.match(rows[1], /刷新失败，数据可能过期/);
  assert.match(rows.join('\n'), /文件 · 变更 \(过期\)/);
  const writes = () => api.calls.filter((c) => ['stage', 'unstage', 'commit'].includes(c[0])).length;
  const before = writes();
  const check = s.git.rows.find((r) => r.tab === 'changes' && r.check);
  if (check) await click(s, check.check.x + 1, check.check.y);
  await press(s, 'tab');
  await press(s, 'tab');
  for (const k of ['s', ' ', 'S', 'c']) await press(s, k);
  assert.equal(writes(), before, 'stale status: 0 writes from clicks and keys');
  assert.match(s.notice, /无法确认 Git 状态/);
  pass('P1-4 checkbox hit areas only on a whole [ ] (3..14 cols), stats yield first, stale status visible in every panel and blocks click / s / S / c');
}

// P1-5. The write lock covers the write and its status only. A slow branches/log refresh does
// not block the next write or hide the result; a busy lock says so.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  const gb = gate(api, 'gitBranches'), gl = gate(api, 'gitLog');
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  await press(s, 's');
  assert.equal(s.writing, false, 'lock released while lists still load');
  assert.match(s.notice, /已暂存 src\/watch\.ts/);
  assert(gb.waiting.length >= 1 && gl.waiting.length >= 1, 'lists refresh in the background');
  // The next write goes through at once.
  await press(s, 's');
  assert.deepEqual(last(api, 'unstage'), ['unstage', { paths: ['src/watch.ts'] }]);
  // A failing background read reports itself as a read failure.
  while (gb.waiting.length) await gb.fail(0);
  while (gl.waiting.length) await gl.release(0);
  assert.doesNotMatch(s.notice, /失败.*暂存|暂存失败/);
  gb.restore();
  gl.restore();
  // While a real write is running, another key says it is busy.
  const gs = gate(api, 'gitStage');
  s.git.index.changes = s.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  const first = s.handle({ text: 's' });
  await settle();
  await s.handle({ text: 'S' });
  assert.match(s.notice, /上一个 Git 操作还在进行/);
  await gs.release();
  await first;
  gs.restore();
  pass('P1-5 write lock: released before branches/log refresh, next write runs at once, read failures stay reads, busy lock gives a hint');
}

// P1-6. Large diffs and lists: parsing and wrapping are cached, long lines are sliced linearly,
// only visible list rows are formatted.
{
  const api = fakeGit();
  const long = 'x'.repeat(120 * 1024);
  api.gitDiff = async (t) => ({ project_id: 'proj', path: t.path, staged: t.staged, has_changes: true, truncated: false, diff: `@@ -1 +1 @@\n-${long}\n+${long}y`, stats: { additions: 1, deletions: 1 } });
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  const t0 = performance.now();
  render(s, 120, 18, true);
  const first = performance.now() - t0;
  const t1 = performance.now();
  for (let i = 0; i < 5; i++) {
    s.git.diffScroll += 3;
    render(s, 120, 18, true);
  }
  const later = (performance.now() - t1) / 5;
  assert(first < 400, `120 KiB line first frame ${first.toFixed(0)} ms`);
  assert(later < 50, `cached frames ${later.toFixed(1)} ms`);
  // 10,000 changed files: a frame stays cheap.
  const many = Array.from({ length: 10000 }, (_, i) => file(`src/f${i}.ts`, { working: 'M', unstaged: true, additions: 1, deletions: 1 }));
  api.external({ files: () => many });
  await s.refreshGit();
  const t2 = performance.now();
  for (let i = 0; i < 3; i++) render(s, 120, 18, true);
  const list = (performance.now() - t2) / 3;
  assert(list < 150, `10k files frame ${list.toFixed(0)} ms`);
  console.log(`  perf: 120 KiB line ${first.toFixed(0)} ms then ${later.toFixed(1)} ms/frame; 10k files ${list.toFixed(0)} ms/frame`);
  pass('P1-6 a 120 KiB single-line diff and a 10,000-file list render without second-long frames (cached parse, linear slicing, visible rows only)');
}

// P2-2 / P2-3. The connection state is never cut; the status box and empty space ignore the wheel.
{
  for (const [label, demo, live, color] of [['● 实时', false, true, true], ['○ 重连中', false, false, true], ['快照', false, true, false], ['示例只读', true, true, true]]) {
    const s = new State({ ...snapshot(), is_demo: demo }, fakeGit(), 'arch');
    s.connected = live;
    for (let w = 1; w <= 160; w++) {
      const top = stripAnsi(render(s, w, 12, color)[0]);
      assert(displayWidth(top) <= w);
      const head = [...label].slice(0, 2).join('');
      if (top.includes(head)) assert(top.includes(label), `${w}: ${label} cut: ${top}`);
    }
  }
  const { s } = await workbench(fakeGit(), 'git');
  await press(s, '4');
  await press(s, 'b');
  render(s, 120, 30);
  const box = s.git.statusBox;
  assert(box, 'status box drawn at 30 rows');
  const sel = s.git.index.branches;
  await wheel(s, box.x + 3, box.y + 1);
  assert.equal(s.git.index.branches, sel, 'wheel over the status box moves nothing');
  pass('P2-2/P2-3 connection state never cut at 1..160 cols (live, reconnecting, snapshot, demo); status box ignores the wheel');
}

// ---- T-1230-09 regressions -------------------------------------------------------------------
// Q0. 1–3 columns × long lines (4096 and 120,000 chars, ASCII and mixed) × file and commit
// previews: no endless wrap, no stack overflow, every row within the width. Child process, 20 s.
{
  const { spawnSync } = await import('node:child_process');
  const probe = `
    const base = ${JSON.stringify(join(root, 'cli/dist/cli/tui/'))};
    const { State } = await import(base + 'state.js');
    const { render } = await import(base + 'render.js');
    const { displayWidth, stripAnsi } = await import(base + 'width.js');
    const snap = { project_id: 'p', project_name: 'p', is_demo: false, runs: [], requests: [], node_freshness: {}, boards: {} };
    const files = [{ path: 'a.ts', index: ' ', working: 'M', staged: false, unstaged: true, untracked: false, modules: [] }];
    const api = (diff) => ({
      gitStatus: async () => ({ is_git: true, branch: 'main', head: 'h', detached: false, ahead: 0, behind: 0, staged_count: 0, unstaged_count: 1, untracked_count: 0, files }),
      gitDiff: async (t) => ({ path: t.path ?? '', commit: t.commit, truncated: false, has_changes: true, stats: { additions: 1, deletions: 0 }, files_changed: t.commit ? [{ path: 'a.ts', status: 'M', additions: 1, deletions: 0 }] : undefined, diff }),
      gitBranches: async () => ({ is_git: true, current: 'main', branches: [], worktrees: [] }),
      gitLog: async () => ({ is_git: true, commits: [{ hash: 'c1', short_hash: 'c1', subject: 's', author: 'a', relative_time: 'now', files: ['a.ts'], modules: [] }] }),
      file: async () => ({}),
    });
    let frames = 0;
    for (const body of ['x'.repeat(4096), 'x'.repeat(120000), '甲' + 'x'.repeat(120000)])
      for (const kind of ['file', 'commit']) {
        const s = new State(snap, api('@@ -0,0 +1 @@\\n+' + body), 'arch');
        await s.handle({ text: '4' });
        if (kind === 'commit') await s.handle({ text: 'l' });
        for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
        for (const w of [1, 2, 3])
          for (const color of [false, true]) {
            const rows = render(s, w, 18, color);
            for (const r of rows) if (displayWidth(stripAnsi(r)) > w) throw new Error('over ' + w + ': ' + stripAnsi(r));
            frames++;
          }
      }
    console.log(frames);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { timeout: 20000, encoding: 'utf8' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(Number(run.stdout.trim()), 3 * 2 * 3 * 2);
  pass('Q0 1–3 cols × 4096 / 120,000-char ASCII and mixed lines × file and commit previews: no hang, no stack overflow, within bounds (child, 20 s)');
}

// Q1. A preview whose read was dropped by a round change is read again; a write that failed
// while the first lists were loading restarts them. Never a permanent loading text.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'l');
  const gd = gate(api, 'gitDiff');
  // j waits on the gated diff: do not await it before releasing.
  const moving = s.handle('j');
  await settle();
  await press(s, '2');
  while (gd.waiting.length) await gd.release();
  gd.restore();
  await moving;
  const reads = api.calls.filter((c) => c[0] === 'diff' && c[1].commit).length;
  await press(s, '4');
  await settle();
  assert(api.calls.filter((c) => c[0] === 'diff' && c[1].commit).length > reads, 'the dropped preview is read again');
  assert.doesNotMatch(plain(s, 140, 28).join('\n'), /正在读取差异/);
  assert.match(plain(s, 140, 28).join('\n'), /\+提交后/);
  // First branches/log still pending, a write fails with 409: the lists are read again.
  const api2 = fakeGit();
  const s2 = new State(snapshot(), api2, 'arch');
  const gb = gate(api2, 'gitBranches'), gl = gate(api2, 'gitLog');
  api2.gitStage = async () => {
    throw new ApiError(409, 'CONFLICT', '冲突');
  };
  const enter = s2.handle({ text: '4' });
  await settle();
  s2.git.index.changes = s2.gitChanges.findIndex((r) => r.kind === 'file' && r.file.path === 'src/watch.ts');
  // The write fails at once; its recovery reads must not wait on the gated first round.
  await s2.handle({ text: 's' });
  await settle();
  assert.match(s2.notice, /冲突/);
  gb.restore();
  gl.restore();
  // The original reads land late and are dropped; the restarted ones fill the lists.
  while (gb.waiting.length) await gb.release();
  while (gl.waiting.length) await gl.release();
  await enter;
  await settle();
  const text = plain(s2, 140, 28).join('\n');
  assert.doesNotMatch(text, /正在读取分支|正在读取提交历史/, text);
  assert.match(text, /\* main ✓/);
  assert.match(text, /c0ffee0 改进代码感知/);
  pass('Q1 a preview dropped by leaving / re-entering is read again; a 409 during the first list reads restarts them; no permanent loading text');
}

// Q2. After the log changes under the selection, the preview follows the selected commit:
// never the new commit's title over the old commit's files or diff.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'l');
  assert.equal(s.git.preview.key, 'c:c0ffee0000');
  // Another branch whose history has none of the old commits.
  api.gitLog = async (limit) => (api.calls.push(['log', limit]), { project_id: 'proj', is_git: true, commits: [{ hash: 'abcdef123456', short_hash: 'abcdef1', subject: '另一条分支的提交', author: 'Dev', relative_time: '刚刚', files: ['x.ts'], modules: [] }] });
  const commitDiff = api.gitDiff;
  api.gitDiff = async (t) => (t.commit === 'abcdef123456' ? { ...(await commitDiff(t)), diff: '@@ -1 +1 @@\n-新分支前\n+新分支后', files_changed: [{ path: 'x.ts', status: 'M', additions: 1, deletions: 1 }] } : commitDiff(t));
  api.external({ branch: 'feat/tree', head: 'def5678' });
  await s.refreshGit();
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(s.git.log.commits[s.git.index.log].hash, 'abcdef123456');
  assert.equal(s.git.preview?.key, 'c:abcdef123456', 'preview re-read for the new selection');
  const text = plain(s, 140, 28).join('\n');
  assert.match(text, /abcdef1 另一条分支的提交/);
  assert.match(text, /\+新分支后/);
  assert.doesNotMatch(text, /\+提交后|src\/scan\.ts {2}\+1 -1/, 'old commit diff never shown');
  // Render-time guard: a mismatched preview is never drawn.
  s.git.preview = { key: 'c:c0ffee0000', data: { diff: '@@ -1 +1 @@\n-旧\n+旧提交的差异', files_changed: [{ path: 'old.ts', status: 'M', additions: 1, deletions: 1 }], truncated: false } };
  const guarded = plain(s, 140, 28).join('\n');
  assert.doesNotMatch(guarded, /旧提交的差异|old\.ts/);
  pass('Q2 log changed under the selection: the preview is cleared and re-read for the new commit; a mismatched preview is never rendered');
}

// Q3. Enter in the commit box checks the status first: stale → no commit, message kept.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'c');
  await s.handle({ text: 'N' });
  api.gitStatus = async () => {
    throw new ApiError(503, 'OFFLINE', 'offline');
  };
  await s.refreshGit();
  assert.equal(s.gitStale, true);
  await press(s, 'enter');
  assert.equal(last(api, 'commit'), undefined, 'no commit on a stale status');
  assert.equal(s.panel?.kind, 'commit', 'commit box stays open');
  assert.equal(s.panel.text, 'N', 'message kept');
  assert.match(s.notice, /已过期，未提交/);
  // Status recovers: the same Enter commits once.
  api.gitStatus = async () => (api.calls.push(['status']), statusOf(initialFiles()));
  await s.refreshGit();
  await press(s, 'enter');
  assert.deepEqual(last(api, 'commit'), ['commit', 'N']);
  pass('Q3 commit Enter on a stale status: no gitCommit, the box and message stay, a refresh is started; after recovery Enter commits once');
}

// Q4. 10 columns, CJK names cut to "…": no checkbox, a click only selects.
{
  const api = fakeGit();
  api.external({ files: () => [file('中文文件.ts', { working: 'M', unstaged: true }), file('中文文档.ts', { working: 'M', unstaged: true })] });
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  const rows = plain(s, 10, 18);
  const fileRows = s.git.rows.filter((r) => r.tab === 'changes' && s.gitChanges[r.index]?.kind === 'file');
  assert(fileRows.length >= 1);
  for (const r of fileRows) {
    assert.match(rows[r.y], /│\[ \] M …\s*│/, rows[r.y]);
    assert.equal(r.check, undefined, '10 cols: no checkbox hit area');
  }
  const writes = () => api.calls.filter((c) => c[0] === 'stage' || c[0] === 'unstage').length;
  const before = writes();
  await click(s, 2, fileRows[0].y);
  assert.equal(writes(), before, '10 cols: click on [ ] writes nothing');
  // 11 columns shows the first character: then the box is a button again.
  render(s, 11, 18);
  assert(s.git.rows.some((r) => r.tab === 'changes' && r.check), '11 cols: checkbox back');
  pass('Q4 10 cols with CJK names cut to …: no checkbox hit area and 0 writes; 11 cols shows 中… and the box works');
}

// Q5. Mixed long lines are wrapped in linear time; the cache is a true LRU of 16 entries.
{
  const { diffRows, diffCacheSize } = await import('../cli/dist/cli/tui/gitView.js');
  const mixed = `@@ -0,0 +1 @@\n+甲${'x'.repeat(120000)}`;
  let t = performance.now();
  const rows = diffRows('q5', mixed, 72);
  const cold = performance.now() - t;
  t = performance.now();
  diffRows('q5', mixed, 50);
  const resize = performance.now() - t;
  assert(cold < 300 && resize < 300, `mixed line: cold ${cold.toFixed(0)} ms, resize ${resize.toFixed(0)} ms`);
  // Rows are whole: the CJK character is kept in one piece and no row exceeds the width.
  assert.equal(rows[1].segs.map((x) => x.text).join('').slice(0, 2), '+甲');
  for (const r of rows) assert(displayWidth(r.segs.map((x) => x.text).join('')) <= 72);
  // LRU: fill 16, touch the first, add one more: the first stays, the second is evicted.
  for (let i = 0; i < 20; i++) diffRows(`lru-${i}`, `@@ -1 +1 @@\n-${i}\n+${i}`, 40);
  assert(diffCacheSize().entries <= 16, `entries ${diffCacheSize().entries}`);
  for (let i = 0; i < 16; i++) diffRows(`k-${i}`, '@@ -1 +1 @@\n-a\n+b', 40);
  const firstRows = diffRows('k-0', '@@ -1 +1 @@\n-a\n+b', 40);
  diffRows('k-new', '@@ -1 +1 @@\n-a\n+b', 40);
  assert.equal(diffRows('k-0', '@@ -1 +1 @@\n-a\n+b', 40), firstRows, 'recently used entry kept');
  assert.equal(diffCacheSize().entries, 16);
  console.log(`  perf: mixed 120 KiB line cold ${cold.toFixed(1)} ms, resize ${resize.toFixed(1)} ms`);
  pass('Q5 mixed (+甲 + 120k x) line wraps in linear time cold and after resize; diff cache is a true LRU of 16');
}

// Q9 (extends Q5). Mixed long lines keep every grapheme whole across the ASCII / non-ASCII
// boundary and lose no character: keycap, combining accent, long ZWJ / combining sequences.
{
  const { diffRows } = await import('../cli/dist/cli/tui/gitView.js');
  const added = (label, body, w) =>
    diffRows(label, `@@ -0,0 +1 @@\n+${body}`, w)
      .filter((r) => r.fill === '37;48;5;22')
      .map((r) => r.segs.map((x) => x.text).join(''));
  const keycap = '1️⃣' + 'a'.repeat(68) + 'CD' + 'y'.repeat(4100);
  const k = added('q9-keycap', keycap, 72);
  for (const r of k) assert(displayWidth(r) <= 72, `keycap row ${displayWidth(r)} > 72`);
  assert.equal(k.join(''), '+' + keycap, 'keycap line intact');
  assert(k[0].startsWith('+1️⃣'), 'keycap cluster kept whole');
  // The full workbench at 120×18 (inner width 72), color and plain: C and D both on screen.
  const api = fakeGit();
  api.gitDiff = async (t) => ({ project_id: 'proj', path: t.path, staged: t.staged, has_changes: true, truncated: false, diff: `@@ -0,0 +1 @@\n+${keycap}`, stats: { additions: 1, deletions: 0 } });
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  for (const color of [false, true]) {
    const rows = render(s, 120, 18, color).map(stripAnsi);
    bounds(render(s, 120, 18, color), 120, 18);
    const pane = s.git.pane;
    const inner = rows.slice(pane.y + 1, pane.y + pane.height - 1).map((r) => {
      let x = 0, out = '';
      for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(r)) {
        if (x > pane.x && x < pane.x + pane.width - 1) out += segment;
        x += displayWidth(segment);
      }
      return out;
    });
    for (const r of inner) assert(displayWidth(r) <= pane.width - 2, `color=${color}: ${displayWidth(r)} > ${pane.width - 2}`);
    const text = inner.join('');
    assert(text.includes('aC') && text.includes('Dy'), `color=${color}: C and D both shown`);
    assert(!/a…\s*y/.test(text), `color=${color}: nothing cut between the a run and the y run`);
  }
  // Inner width 6: the accent stays with its e.
  const accent = 'abcdé' + 'z'.repeat(4100);
  const a = added('q9-accent', accent, 6);
  assert.equal(a[0], '+abcdé');
  assert.equal(a.join(''), '+' + accent);
  for (const r of a) assert(displayWidth(r) <= 6);
  // A ZWJ family and an e with 17 combining marks (more than 16 UTF-16 units) stay whole.
  const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
  const marks = 'e' + Array.from({ length: 17 }, (_, i) => String.fromCharCode(0x301 + i)).join('');
  const long = family + marks + 'q'.repeat(4100);
  const z = added('q9-zwj', long, 10);
  assert.equal(z.join(''), '+' + long);
  assert(z[0].startsWith('+' + family + marks), 'long clusters on one row, unsplit');
  for (const r of z) assert(displayWidth(r) <= 10);
  // Surrogate-pair boundary at 16 UTF-16 units & 19-unit toned ZWJ family at row wrap.
  const tailBody = 'a'.repeat(4102) + 'e' + '\u0301'.repeat(14) + '\u{1D165}';
  const tailRows = added('q9-surrogate-tail', tailBody, 72);
  assert.equal(tailRows.join(''), '+' + tailBody, 'trailing astral combining mark preserved');
  assert(tailRows.at(-1).endsWith('e' + '\u0301'.repeat(14) + '\u{1D165}'), 'cluster never split across rows');
  for (const r of tailRows) assert(displayWidth(r) <= 72);
  const tonedFamily = '\u{1F468}\u{1F3FF}\u200D\u{1F469}\u{1F3FF}\u200D\u{1F467}\u{1F3FF}\u200D\u{1F466}\u{1F3FF}';
  const wrapBody = 'a'.repeat(69) + tonedFamily + 'y'.repeat(4100);
  const wrapRows = added('q9-toned-zwj', wrapBody, 72);
  assert.equal(wrapRows.join(''), '+' + wrapBody, '19-unit toned ZWJ preserved');
  assert(wrapRows[0].endsWith(tonedFamily) || wrapRows[1].startsWith(tonedFamily), '19-unit toned ZWJ never split across line wrap');
  for (const r of wrapRows) assert(displayWidth(r) <= 72);
  // Still linear: cold and resize of the 120 KiB mixed line.
  const mixed = `@@ -0,0 +1 @@\n+1️⃣${'x'.repeat(120000)}é`;
  let t = performance.now();
  diffRows('q9-mixed', mixed, 72);
  const cold = performance.now() - t;
  t = performance.now();
  diffRows('q9-mixed', mixed, 51);
  const resize = performance.now() - t;
  assert(cold < 100 && resize < 100, `cold ${cold.toFixed(1)} ms, resize ${resize.toFixed(1)} ms`);
  console.log(`  perf: keycap + 120k x + é cold ${cold.toFixed(1)} ms, resize ${resize.toFixed(1)} ms`);
  pass('Q9 mixed long lines: keycap 1️⃣ / e + U+0301 / ZWJ family / 17 combining marks stay whole, C and D both shown at 120×18, zero lost characters, still < 100 ms');
}

// Q10. HEAD moves while the first branch/log reads are still running: those old reads are
// dropped, a fresh refresh fills the lists, and checkout back to main works.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'arch');
  await press(s, '4');
  await press(s, 'b');
  // Re-enter on main and hold this entry's branch and log reads (they describe main).
  const gb = gate(api, 'gitBranches'), gl = gate(api, 'gitLog');
  const again = s.handle({ text: '4' });
  await settle();
  // Whatever reads are now in flight were started before the move.
  if (!gb.waiting.length) void s['loadTab']('branches', true);
  if (!gl.waiting.length) void s['loadTab']('log', true);
  await settle();
  assert(gb.waiting.length >= 1 && gl.waiting.length >= 1, 'old reads held');
  const old = { b: gb.waiting.splice(0), l: gl.waiting.splice(0) };
  // Another terminal checks out feat/tree with a new commit; the TUI sees it in the status.
  const newCommit = { hash: 'abcdef1234567', short_hash: 'abcdef1', subject: '另一条分支的新提交', author: 'Dev', relative_time: '刚刚', files: ['x.ts'], modules: [] };
  const realLog = api.gitLog;
  gl.restore();
  gb.restore();
  api.external({ branch: 'feat/tree', head: 'abcdef1' });
  api.gitLog = async (limit) => (api.calls.push(['log', limit]), { project_id: 'proj', is_git: true, commits: [newCommit] });
  await s.refreshGit();
  for (let i = 0; i < 5; i++) await settle();
  // The old replies (taken before the move: main, old log) arrive last.
  api.external({ branch: 'main' });
  for (const w of old.b) w.run();
  api.external({ branch: 'feat/tree' });
  api.gitLog = realLog;
  for (const w of old.l) w.run();
  await Promise.all([...old.b, ...old.l].map((w) => w.d.promise.catch(() => {})));
  for (let i = 0; i < 5; i++) await settle();
  await again;
  const text = plain(s, 140, 28).join('\n');
  assert.equal(s.git.branches.current, 'feat/tree', 'branches from after the move');
  assert.match(text, /\* feat\/tree/);
  assert.equal(s.git.log.commits[0].hash, 'abcdef1234567', 'log from after the move');
  assert.deepEqual(s.git.stale, {}, 'stale cleared by the fresh reads only');
  // Enter on main really checks out.
  s.git.index.branches = s.git.branches.branches.findIndex((b) => b.name === 'main');
  await press(s, 'enter');
  assert.deepEqual(last(api, 'checkout'), ['checkout', 'main']);
  assert.doesNotMatch(s.notice, /已在分支 main 上/);
  pass('Q10 HEAD moved while old branch/log reads were held: late replies dropped, * feat/tree + new log, stale cleared, Enter on main checks out');
}

// Q6. Header paths: an exact two-sided match first, then one unambiguous rename pair.
{
  const { headerPath } = await import('../cli/dist/cli/tui/gitView.js');
  const h = 'diff --git a/foo b/bar.ts b/foo b/bar.ts';
  assert.equal(headerPath(h, ['bar.ts', 'foo b/bar.ts']), 'foo b/bar.ts');
  assert.equal(headerPath(h, ['foo b/bar.ts', 'bar.ts']), 'foo b/bar.ts');
  assert.equal(headerPath(h, ['bar.ts']), 'foo b/bar.ts', 'a suffix alone is not trusted; equal halves are');
  assert.equal(headerPath('diff --git a/old.ts b/new.ts', ['new.ts', 'old.ts']), 'new.ts');
  assert.equal(headerPath('diff --git a/x b/y', ['y']), 'a/x b/y', 'unknown pair kept as written');
  pass('Q6 headerPath: exact two-sided match, then a unique known rename pair, else the header as written');
}

// Q7. One checkout reads branches and the log once each; a stale status on checkout Enter
// re-reads the status so the user can recover.
{
  const api = fakeGit();
  const { s } = await workbench(api, 'git');
  await press(s, '4');
  await press(s, 'b');
  await press(s, 'j');
  const count = (k) => api.calls.filter((c) => c[0] === k).length;
  const [b0, l0] = [count('branches'), count('log')];
  await press(s, 'enter');
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(s.git.status.branch, 'feat/tree');
  assert.equal(count('branches') - b0, 1, 'branches read once after checkout');
  assert.equal(count('log') - l0, 1, 'log read once after checkout');
  // Stale status: Enter refreshes the status (not only branches); after recovery checkout works.
  const real = api.gitStatus;
  api.gitStatus = async () => {
    throw new ApiError(503, 'OFFLINE', 'offline');
  };
  await s.refreshGit();
  assert.equal(s.gitStale, true);
  api.gitStatus = real;
  s.git.index.branches = s.git.branches.branches.findIndex((x) => x.name === 'main');
  await press(s, 'enter');
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(s.gitStale, false, 'Enter re-read the status');
  assert.equal(last(api, 'checkout')[1], 'feat/tree', 'no checkout while stale');
  await press(s, 'enter');
  assert.deepEqual(last(api, 'checkout'), ['checkout', 'main']);
  pass('Q7 checkout refreshes branches and log once each; Enter on a stale status re-reads it, and the next Enter checks out');
}

// Q8. --once --view git: one 5 s budget for entering the workbench and the first preview. A
// slower diff is drawn as loading, with a notice; a normal one is drawn in full.
{
  const { spawnSync } = await import('node:child_process');
  const script = (ms) => `
    const base = ${JSON.stringify(join(root, 'cli/dist/cli/tui/'))};
    const client = await import(base + 'client.js');
    const later = (v, t) => new Promise((r) => setTimeout(() => r(v), t));
    const files = [{ path: 'a.ts', index: ' ', working: 'M', staged: false, unstaged: true, untracked: false, modules: [] }];
    Object.assign(client.Client.prototype, {
      boards: async () => ({ project_id: 'p', project_name: 'p', is_demo: false, runs: [], requests: [], node_freshness: {}, boards: {} }),
      gitStatus: async () => ({ is_git: true, branch: 'main', head: 'h', detached: false, ahead: 0, behind: 0, staged_count: 0, unstaged_count: 1, untracked_count: 0, files }),
      gitDiff: (t) => later({ path: t.path, truncated: false, stats: { additions: 1, deletions: 1 }, diff: '@@ -1 +1 @@\\n-a\\n+b' }, ${ms}),
      gitBranches: async () => ({ is_git: true, current: 'main', branches: [], worktrees: [] }),
      gitLog: async () => ({ is_git: true, commits: [] }),
    });
    const { runTui } = await import(base + 'index.js');
    const t = Date.now();
    await runTui(1, 'p', { once: true, view: 'git', width: 80, height: 14 });
    process.stderr.write('ELAPSED ' + (Date.now() - t));
    process.exit(0);`;
  const run = (ms) => spawnSync(process.execPath, ['--input-type=module', '-e', script(ms)], { timeout: 15000, encoding: 'utf8' });
  const slow = run(5300);
  assert.ifError(slow.error);
  const elapsed = Number(/ELAPSED (\d+)/.exec(slow.stderr)[1]);
  assert(elapsed >= 4900 && elapsed < 5400, `slow diff: ${elapsed} ms`);
  assert.match(slow.stdout, /5 秒内未全部读到/);
  assert.doesNotMatch(slow.stdout, /\x1b/);
  const fast = run(100);
  assert.match(fast.stdout, /\+b/);
  assert.doesNotMatch(fast.stdout, /5 秒内未全部读到|正在读取差异/);
  pass(`Q8 --once --view git: one 5 s budget (slow diff returned after ${elapsed} ms with a notice), a normal diff is drawn in full`);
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
