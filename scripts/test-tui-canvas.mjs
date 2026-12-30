// npm run test:tui-canvas — V1.4.1 terminal 2D canvas and layout engine (docs/CONTRACT.md §8.4).
// Pure in-process checks against cli/dist; no daemon, no terminal, no files outside the repo.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CellBuffer, cleanText, drawBox, fitText, mergeLine } from '../cli/dist/cli/tui/canvas.js';
import { buildArchScene, buildJourneyScene, buildWorkScene, focusScroll, neighborOf } from '../cli/dist/cli/tui/layout.js';
import { displayWidth, stripAnsi } from '../cli/dist/cli/tui/width.js';

const root = fileURLToPath(new URL('../', import.meta.url));
let passed = 0;
const pass = (label) => {
  passed++;
  console.log('PASS', label);
};
// Spelled with escapes so this file itself never contains the terms in plain text.
const BANNED = ['\u951a\u70b9', '\u5904\u5f85\u6838\u5bf9', '\u5b9a\u4f4d\u5931\u6548', '\u626b\u63cf\u53d1\u73b0', '\u5206\u652f\u7eed\u63a5', '\u4efb\u52a1\u5305', '\u5b58\u4e3a\u5907\u5fd8'];
const now = '2026-12-28T10:00:00Z';

/** Every rendered viewport: exactly `height` lines, none wider than `width`, no stray controls. */
function bounded(out, width, height, label) {
  assert.equal(out.lines.length, height, `${label}: ${out.lines.length} lines, want ${height}`);
  out.lines.forEach((line, i) => {
    const w = displayWidth(stripAnsi(line));
    assert.ok(w <= width, `${label}: line ${i} is ${w} > ${width}: ${JSON.stringify(stripAnsi(line))}`);
    assert.ok(!/[\x00-\x08\x0a-\x1a\x1c-\x1f\x7f]/.test(line), `${label}: control char on line ${i}`);
  });
  for (const h of out.hits) {
    assert.ok(h.x >= 0 && h.y >= 0 && h.width > 0 && h.height > 0, `${label}: hit ${JSON.stringify(h)}`);
    assert.ok(h.x + h.width <= width && h.y + h.height <= height, `${label}: hit outside viewport ${JSON.stringify(h)}`);
  }
}
const plain = (out) => out.lines.map(stripAnsi);
/** The cell at (x, y) of a plain viewport, by display column. */
function cellAt(lines, x, y) {
  let col = 0;
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(lines[y] ?? '')) {
    const w = displayWidth(segment);
    if (col === x) return segment;
    if (col < x && col + w > x) return '\u0000wide-tail';
    col += w;
  }
  return ' ';
}
const show = (out) => out.lines.map((l) => '│' + stripAnsi(l)).join('\n');

// ---- Fixture: a 9-module, 4-layer architecture like the demo project ---------------------------
const n = (id, title, layer, extra = {}) => ({ id, title, layer, ...extra });
const arch = {
  board_id: 'live',
  title: 'Glasspipe 是怎么工作的',
  dimension: 'architecture',
  view_mode: 'architecture',
  nodes: [
    n('canvas', '网页端', 'client', { child_board_id: 'canvas-flow', spec: { responsibility: '显示地图和工作白盒' } }),
    n('agent-clients', 'AI 工具', 'client', { spec: { responsibility: 'Claude Code、Codex 通过 MCP 读写' } }),
    n('tui', '终端 TUI', 'client', { planned: true }),
    n('http-api', 'HTTP / WS 接口', 'gateway', { short_title: '接口', spec: { responsibility: 'REST 与 WebSocket 推送' } }),
    n('mcp-tools', 'MCP 工具', 'gateway'),
    n('projects', '项目管理', 'core', { spec: { responsibility: '多项目切换、代码核对' } }),
    n('watcher', '本机工作采集', 'core', { short_title: '工作采集' }),
    n('storage', '本机存储', 'storage', { spec: { responsibility: '存在 ~/.glasspipe' } }),
    n('repo', '项目仓库', 'storage'),
  ],
  edges: [
    { source: 'canvas', target: 'http-api', label: 'REST/WS' },
    { source: 'tui', target: 'http-api', label: 'REST/WS' },
    { source: 'agent-clients', target: 'mcp-tools', label: '调用工具' },
    { source: 'http-api', target: 'projects', label: '转交' },
    { source: 'mcp-tools', target: 'projects', label: '转交' },
    { source: 'watcher', target: 'projects', label: '上报活动' },
    { source: 'projects', target: 'storage', label: '存画布' },
    { source: 'watcher', target: 'repo', label: '读 git', kind: 'guard' },
  ],
};
const childBoard = {
  board_id: 'canvas-flow',
  title: '网页端 · 打开模块',
  dimension: 'architecture',
  view_mode: 'tree',
  nodes: [n('a', 'a'), n('b', 'b'), n('c', 'c')],
  edges: [],
};
const journey = {
  board_id: 'journey',
  title: '用户全流程',
  dimension: 'journey',
  view_mode: 'tree',
  nodes: [
    { id: 'open-map', title: '打开项目地图', kind: 'page' },
    { id: 'ask-map', title: '让 AI 画框架图', short_title: '让 AI 画图', kind: 'action', child_board_id: 'canvas-flow' },
    { id: 'search', title: '粘贴报错原文', short_title: '搜报错', kind: 'action' },
    { id: 'mark-change', title: '在图上标一处修改', short_title: '标给 AI 改', kind: 'branch' },
    { id: 'done', title: 'AI 改完待确认', kind: 'outcome' },
    { id: 'conflict', title: '待办已更新', kind: 'error' },
    { id: 'logo-home', title: '点左上角 Logo', short_title: '点 Logo', kind: 'action', state_effect: 'return', return_target: '首页' },
    { id: 'toggle-list', title: '切换文字列表', kind: 'action', state_effect: 'inline' },
    { id: 'demo-write', title: '在示例项目里提修改', short_title: '示例里提修改', kind: 'outcome', state_effect: 'silent' },
  ],
  edges: [
    { source: 'open-map', target: 'ask-map', label: '还没有图', kind: 'branch' },
    { source: 'open-map', target: 'search', label: '找报错', kind: 'branch' },
    { source: 'open-map', target: 'mark-change', label: '想改一处', kind: 'branch' },
    { source: 'mark-change', target: 'done', label: '已提交' },
    { source: 'mark-change', target: 'conflict', label: '版本冲突' },
    { source: 'open-map', target: 'logo-home', label: '迷路了', kind: 'guard' },
    { source: 'open-map', target: 'toggle-list', label: '换个看法', kind: 'guard' },
    { source: 'mark-change', target: 'demo-write', label: '示例项目', kind: 'guard' },
  ],
};
const run = {
  id: 'run-1',
  harness: 'Claude Code',
  title: '给 TUI 加 2D 画布',
  updated_at: now,
  status: 'running',
  macro_summary: '改造终端画布：新增 2D 框线与布局引擎，正在跑测试',
  phases: [
    { kind: 'explore', title: '调研', status: 'ok', summary: '读契约与类型' },
    { kind: 'implement', title: '改造', status: 'running', summary: '写 canvas 与 layout' },
    { kind: 'verify', title: '验证', status: 'pending', summary: '跑 test:tui-canvas' },
  ],
  touched_modules: [
    { board_id: 'live', node_id: 'canvas', title: '网页端', activity: 'edit', span_count: 4 },
    { board_id: 'live', node_id: 'projects', title: '项目管理', activity: 'read', span_count: 2 },
    { board_id: 'journey', node_id: 'mark-change', title: '标给 AI 改', activity: 'edit', span_count: 1 },
  ],
  spans: [
    { tool_name: 'Read', title: '读 canvasTypes.ts', status: 'ok' },
    { tool_name: 'Edit', title: '写 layout.ts', status: 'ok' },
    { tool_name: 'Bash', title: 'npm run test:tui-canvas', status: 'running' },
  ],
};
const run2 = { id: 'run-0', harness: 'Codex', title: '修复 TUI 审查问题', updated_at: '2026-12-27T10:00:00Z', status: 'ok', phases: [], touched_modules: [], spans: [] };
const snapshot = {
  instance_id: 'i',
  stream_id: 's',
  seq: 0,
  project_id: 'p',
  project_name: 'glasspipe',
  is_demo: false,
  boards: { live: arch, 'canvas-flow': childBoard, journey },
  runs: [run, run2],
  requests: [{ id: 'R1', revision: 1, state: 'review', board_id: 'live', node_id: 'projects', instruction: 'x' }],
  node_freshness: {},
  live_activity: { node_matches: { 'live:watcher': { is_actively_touched: true, dirty_files: [] } } },
};
const archScene = (W, H, selectedId, board = arch, snap = snapshot) =>
  buildArchScene({ snapshot: snap, board, selectedId, viewportWidth: W, viewportHeight: H });
const journeyScene = (W, H, selectedId, collapsed = []) =>
  buildJourneyScene({ snapshot, board: journey, selectedId, collapsedIds: new Set(collapsed), viewportWidth: W, viewportHeight: H });
const workScene = (W, H, opts = {}) =>
  buildWorkScene({
    snapshot,
    runs: [run, run2],
    selectedRunId: 'run-1',
    selectedPhaseIndex: 1,
    spansExpanded: false,
    viewportWidth: W,
    viewportHeight: H,
    ...opts,
  });
// Stable module card ids (P0-1): module:<run>:<board>:<node>, each part URI-encoded.
const mid = (runId, boardId, nodeId, occ = 1) =>
  `module:${encodeURIComponent(runId)}:${encodeURIComponent(boardId)}:${encodeURIComponent(nodeId)}${occ > 1 ? `#${occ}` : ''}`;
const M0 = mid('run-1', 'live', 'canvas'),
  M1 = mid('run-1', 'live', 'projects'),
  M2 = mid('run-1', 'journey', 'mark-change');
const view = (scene, W, H, color = false, sx, sy) => {
  const at = sx === undefined ? focusScroll(scene, W, H, 0, 0) : { scrollX: sx, scrollY: sy };
  return scene.render({ width: W, height: H, scrollX: at.scrollX, scrollY: at.scrollY, color });
};

// ---- 1. CellBuffer -------------------------------------------------------------------------------
{
  const buf = new CellBuffer(12, 3);
  drawBox(buf, 0, 0, 12, 3, 'round', 'border');
  buf.text(2, 1, '中文中文中文中文', undefined, 8);
  const [top, mid, bot] = buf.render({ width: 12, height: 3, scrollX: 0, scrollY: 0, color: false });
  assert.equal(top, '╭──────────╮');
  assert.equal(mid, '│ 中文中文 │', 'wide text stays inside, right border intact');
  assert.equal(bot, '╰──────────╯');
  // An odd number of free cells: the wide glyph that would straddle the border is not written.
  const odd = new CellBuffer(9, 1);
  odd.put(0, 0, '│', 'border', 1);
  odd.put(8, 0, '│', 'border', 1);
  odd.text(1, 0, '中文中文中', undefined, 7);
  assert.equal(odd.render({ width: 9, height: 1, scrollX: 0, scrollY: 0, color: false })[0], '│中文中 │');
  // Overwriting either half of a wide glyph clears both halves.
  const over = new CellBuffer(6, 1);
  over.text(0, 0, '中文中');
  over.put(1, 0, '│', 'border', 1);
  over.put(4, 0, '┃', 'border', 1);
  // 中(0-1) 文(2-3) 中(4-5): `│` at 1 clears the first 中, `┃` at 4 clears the second one.
  assert.equal(over.render({ width: 6, height: 1, scrollX: 0, scrollY: 0, color: false })[0], ' │文┃');
  // A wide glyph that does not fit at the right edge of the buffer is skipped.
  const edge = new CellBuffer(3, 1);
  edge.text(0, 0, 'a中文');
  assert.equal(edge.render({ width: 3, height: 1, scrollX: 0, scrollY: 0, color: false })[0], 'a中');
  // Clipping through a wide glyph on either side of the window turns it into a space.
  const clip = new CellBuffer(8, 1);
  clip.text(0, 0, '中文中文');
  // Cells: 中 0-1, 文 2-3, 中 4-5, 文 6-7. Lines are right-trimmed.
  for (const [sx, w, want] of [
    [1, 4, ' 文'], // tail of 中 → space, 文, head of 中 would overflow → space
    [0, 3, '中'], // 文 would cross the right edge
    [1, 3, ' 文'],
    [3, 5, ' 中文'], // tail of 文 → space
    [2, 4, '文中'],
  ]) {
    const [line] = clip.render({ width: w, height: 1, scrollX: sx, scrollY: 0, color: false });
    assert.equal(line, want, `clip scrollX=${sx} width=${w}`);
    assert.ok(displayWidth(line) <= w);
  }
  // Always exactly `height` lines, even past the buffer end.
  const lines = buf.render({ width: 40, height: 7, scrollX: 0, scrollY: 1, color: false });
  assert.equal(lines.length, 7);
  assert.equal(lines[5], '');
  // Color output: same text once ANSI is stripped, and every style is closed.
  const colored = buf.render({ width: 12, height: 3, scrollX: 0, scrollY: 0, color: true });
  assert.ok(colored[0].includes('\x1b['), 'color uses SGR');
  assert.deepEqual(colored.map(stripAnsi), [top, mid, bot]);
  for (const l of colored) if (l.includes('\x1b[')) assert.ok(l.endsWith('\x1b[0m'), `style closed: ${JSON.stringify(l)}`);
  assert.ok(!top.includes('\x1b'), 'no color when disabled');
  // Box styles and connector merging.
  const boxes = new CellBuffer(17, 3);
  drawBox(boxes, 0, 0, 5, 3, 'round', 'border');
  drawBox(boxes, 6, 0, 5, 3, 'bold', 'selected');
  drawBox(boxes, 12, 0, 5, 3, 'dashed', 'planned');
  assert.deepEqual(boxes.render({ width: 17, height: 3, scrollX: 0, scrollY: 0, color: false }), [
    '╭───╮ ┏━━━┓ ┌┄┄┄┐',
    '│   │ ┃   ┃ ┆   ┆',
    '╰───╯ ┗━━━┛ └┄┄┄┘',
  ]);
  assert.equal(mergeLine('─', '│'), '┼');
  assert.equal(mergeLine('╮', '╰'), '┼');
  assert.equal(mergeLine('│', '╰'), '├');
  assert.equal(mergeLine('─', '╭'), '┬');
  assert.equal(mergeLine('▶', '─'), '▶');
  // Project text: controls, bidi overrides and tabs are removed; words are kept verbatim.
  assert.equal(cleanText('a\tb\x1b[31mc‮D⁦E\x07'), 'a bcDE');
  const verbatim = BANNED.join(' ');
  assert.equal(cleanText(verbatim), verbatim);
  assert.equal(fitText('中文中文', 5), '中文…');
  assert.equal(fitText('abc', 3), 'abc');
  pass('CellBuffer: wide glyphs never tear borders, clipping never overflows, color and plain output');
}

// ---- 2. Architecture -----------------------------------------------------------------------------
{
  const sizes = [
    [140, 18],
    [140, 16],
    [180, 22],
    [120, 16],
    [100, 14],
    [60, 20],
    [48, 14],
  ];
  for (const [W, H] of sizes)
    for (const sel of [undefined, ...arch.nodes.map((x) => x.id)]) {
      const scene = archScene(W, H, sel);
      for (const color of [false, true]) bounded(view(scene, W, H, color), W, H, `arch ${W}x${H} ${sel} color=${color}`);
      // Every scroll position, including out-of-range ones, stays bounded and clamped.
      for (const [sx, sy] of [[-5, -5], [999, 999], [scene.worldWidth, 0], [3, 2]]) {
        const out = scene.render({ width: W, height: H, scrollX: sx, scrollY: sy, color: false });
        bounded(out, W, H, `arch ${W}x${H} scroll ${sx},${sy}`);
        assert.ok(out.scrollX >= 0 && out.scrollX <= Math.max(0, scene.worldWidth - W));
        assert.ok(out.scrollY >= 0 && out.scrollY <= Math.max(0, scene.worldHeight - H));
      }
    }
  const scene = archScene(140, 16, 'projects');
  const out = view(scene, 140, 16, false);
  const text = plain(out).join('\n');
  // Layout A: the whole 9-module map fits in the strip without scrolling.
  assert.ok(scene.worldWidth <= 140 && scene.worldHeight <= 16, `world ${scene.worldWidth}x${scene.worldHeight}`);
  assert.deepEqual(out.canScroll, { left: false, right: false, up: false, down: false });
  // Columns by layer, left to right.
  const header = plain(out)[0];
  const at = (s) => header.indexOf(s);
  assert.ok(at('client') === 0 && at('client') < at('gateway') && at('gateway') < at('core') && at('core') < at('storage'), header);
  const cards = new Map(scene.cards.map((c) => [c.id, c]));
  assert.equal(cards.get('canvas').col, 0);
  assert.equal(cards.get('http-api').col, 1);
  assert.equal(cards.get('projects').col, 2);
  assert.equal(cards.get('storage').col, 3);
  // Box styles: selected bold, planned dashed, others rounded; badges and child count shown.
  for (const glyph of ['┏', '┓', '┗', '┛', '┃', '╭', '╰', '┌', '┄', '┆', '▶']) assert.ok(text.includes(glyph), `glyph ${glyph}`);
  const sel = cards.get('projects');
  assert.equal(cellAt(plain(out), sel.x, sel.y), '┏');
  assert.equal(cellAt(plain(out), sel.x + sel.width - 1, sel.y + sel.height - 1), '┛');
  const tui = cards.get('tui');
  assert.equal(cellAt(plain(out), tui.x, tui.y), '┌', 'planned card is dashed');
  assert.ok(text.includes('●待审') && text.includes('⚡AI') && text.includes('+3') && text.includes('规划'), 'badges');
  assert.ok(text.includes('REST/WS') && text.includes('存画布') && text.includes('转交'), 'edge labels');
  assert.ok(text.includes('┄┄▶'), 'guard edge dashed');
  // Every card shows its title on row 1 between its own borders.
  for (const c of scene.cards) {
    const row = plain(out)[c.y + 1];
    const node = arch.nodes.find((x) => x.id === c.id);
    const t = node.short_title || node.title;
    assert.ok(row.includes(t.slice(0, 2)), `${c.id} title on its row`);
    assert.ok(['│', '┃', '┆'].includes(cellAt(plain(out), c.x, c.y + 1)), `${c.id} left border`);
    assert.ok(['│', '┃', '┆'].includes(cellAt(plain(out), c.x + c.width - 1, c.y + 1)), `${c.id} right border`);
  }
  // Each forward edge ends in an arrow right before its target card.
  for (const e of arch.edges) {
    const T = cards.get(e.target);
    assert.equal(cellAt(plain(out), T.x - 1, T.y + 1), '▶', `arrow into ${e.target}`);
  }
  // Highlight: only edges touching the selected card are bright.
  const colored = view(scene, 140, 16, true).lines.join('\n');
  const BRIGHT = '\x1b[1;96m';
  const brightRuns = [...colored.matchAll(/\x1b\[1;96m([^\x1b]*)/g)].map((m) => m[1]).join('');
  assert.ok(brightRuns.includes('▶') && brightRuns.includes('━'), 'selected card and its edges are bright');
  const dimScene = archScene(140, 16, 'repo');
  const dimText = view(dimScene, 140, 16, true).lines.join('\n');
  // With 项目仓库 selected, the 存画布 edge (projects → storage) is not highlighted.
  const labelTone = (s, label) => {
    const i = s.indexOf(label);
    const before = s.slice(0, i);
    const sgr = before.lastIndexOf('\x1b[');
    return before.slice(sgr, before.indexOf('m', sgr) + 1);
  };
  assert.equal(labelTone(dimText, '存画布'), '\x1b[90m', 'unrelated edge label stays dim');
  assert.equal(labelTone(colored, '存画布'), '\x1b[96m', 'outgoing edge label of the selection is bright');
  assert.ok(colored.includes(BRIGHT));
  // Neighbors: → follows outgoing edges, ← incoming, ↑/↓ inside the column; all connected.
  const nb = (id, dir) => neighborOf(scene, id, dir);
  assert.equal(nb('canvas', 'right'), 'http-api');
  assert.equal(nb('agent-clients', 'right'), 'mcp-tools');
  assert.equal(nb('http-api', 'right'), 'projects');
  assert.equal(nb('projects', 'right'), 'storage');
  assert.equal(nb('watcher', 'right'), 'repo');
  assert.equal(nb('storage', 'left'), 'projects');
  assert.equal(nb('repo', 'left'), 'watcher');
  assert.ok(['http-api', 'mcp-tools', 'watcher'].includes(nb('projects', 'left')));
  assert.equal(nb('projects', 'down'), 'watcher');
  assert.equal(nb('watcher', 'up'), 'projects');
  const col0 = scene.cards.filter((c) => c.col === 0).sort((a, b) => a.y - b.y).map((c) => c.id);
  assert.equal(nb(col0[0], 'down'), col0[1]);
  assert.equal(nb(col0[1], 'up'), col0[0]);
  assert.equal(nb(col0[0], 'up'), undefined);
  for (const c of scene.cards)
    for (const dir of ['left', 'right', 'up', 'down']) {
      const to = c.neighbors[dir];
      if (!to) continue;
      const t = cards.get(to);
      assert.ok(t, `${c.id}.${dir} → known card`);
      if (dir === 'right') assert.ok(t.x >= c.x + c.width, `${c.id} → ${to} is to the right`);
      if (dir === 'left') assert.ok(t.x + t.width <= c.x, `${c.id} ← ${to} is to the left`);
      if (dir === 'down') assert.ok(t.y >= c.y + c.height, `${c.id} ↓ ${to} is below`);
      if (dir === 'up') assert.ok(t.y + t.height <= c.y, `${c.id} ↑ ${to} is above`);
    }
  // Reachability: every card is reachable from the first by arrow keys.
  const seen = new Set([scene.cards[0].id]);
  const queue = [scene.cards[0].id];
  while (queue.length) {
    const id = queue.shift();
    for (const dir of ['left', 'right', 'up', 'down']) {
      const to = nb(id, dir);
      if (to && !seen.has(to)) seen.add(to), queue.push(to);
    }
  }
  assert.equal(seen.size, scene.cards.length, 'all cards reachable with ←→↑↓');
  assert.equal(neighborOf(scene, undefined, 'right'), 'projects', 'no current id: start at the focused card');
  // HitRects: one per card, exactly where the card is drawn.
  assert.equal(out.hits.length, scene.cards.length);
  for (const h of out.hits) {
    const c = cards.get(h.target.id);
    assert.equal(h.target.kind, 'node');
    assert.deepEqual([h.x, h.y, h.width, h.height], [c.x - out.scrollX, c.y - out.scrollY, c.width, c.height]);
    assert.ok(['╭', '┏', '┌'].includes(cellAt(plain(out), h.x, h.y)), `hit ${c.id} starts on a card corner`);
  }
  // Narrow pane: the camera follows the selection and hit rects shift with it.
  const narrow = archScene(48, 14, 'storage');
  const nOut = view(narrow, 48, 14);
  assert.ok(nOut.scrollX > 0, 'scrolled to the right column');
  const st = narrow.cards.find((c) => c.id === 'storage');
  const hit = nOut.hits.find((h) => h.target.id === 'storage');
  assert.ok(hit && hit.x === st.x - nOut.scrollX && hit.x + hit.width <= 48, 'storage fully visible');
  assert.ok(nOut.canScroll.left);
  // Topological fallback when no module has a layer.
  const flat = { ...arch, nodes: arch.nodes.map(({ layer, ...rest }) => rest) };
  const flatScene = archScene(140, 18, 'projects', flat);
  const fc = new Map(flatScene.cards.map((c) => [c.id, c]));
  assert.ok(fc.get('canvas').col < fc.get('http-api').col && fc.get('http-api').col < fc.get('projects').col && fc.get('projects').col < fc.get('storage').col, 'rank columns follow the edges');
  bounded(view(flatScene, 140, 18), 140, 18, 'flat arch');
  // Cycles, self loops, back edges and same-column edges stay bounded.
  const tangled = {
    ...arch,
    edges: [
      ...arch.edges,
      { source: 'storage', target: 'canvas', label: '回写' },
      { source: 'projects', target: 'projects' },
      { source: 'canvas', target: 'tui', label: '同列' },
      { source: 'canvas', target: 'repo', label: '跨列' },
    ],
  };
  for (const [W, H] of sizes) bounded(view(archScene(W, H, 'canvas', tangled), W, H, true), W, H, `tangled ${W}x${H}`);
  // Empty board.
  const empty = archScene(80, 10, undefined, { ...arch, nodes: [], edges: [] });
  bounded(view(empty, 80, 10), 80, 10, 'empty arch');
  assert.equal(empty.cards.length, 0);
  pass('buildArchScene: layer columns, boxes, orthogonal arrows, selected-edge highlight, neighbors, hit rects, 140×18 / 100×14 / 60×20 / 48×14');
}

// ---- 3. Journey ----------------------------------------------------------------------------------
{
  for (const [W, H] of [[140, 18], [140, 16], [120, 16], [100, 14], [80, 20], [64, 16], [63, 16], [56, 22], [48, 14]])
    for (const sel of [undefined, ...journey.nodes.map((x) => x.id)])
      for (const collapsed of [[], ['mark-change'], ['open-map']])
        bounded(view(journeyScene(W, H, sel, collapsed), W, H, true), W, H, `journey ${W}x${H} ${sel} ${collapsed}`);
  const scene = journeyScene(140, 18, 'mark-change');
  const out = view(scene, 140, 18, false, 0, 0);
  const text = plain(out).join('\n');
  const cards = new Map(scene.cards.map((c) => [c.id, c]));
  // Left to right by depth.
  assert.ok(cards.get('open-map').x < cards.get('mark-change').x && cards.get('mark-change').x < cards.get('done').x);
  assert.equal(cards.get('open-map').col, 0);
  assert.equal(cards.get('done').col, 2);
  // Shared trunk: `─┬─` on the parent row, `├─` in the middle, guard `╰┄` at the end.
  const parentRow = plain(out)[cards.get('open-map').y + 1];
  assert.ok(/─┬─/.test(parentRow), parentRow);
  assert.ok(text.includes('├─') && text.includes('▶'), 'middle branches');
  assert.ok(/╰┄+/.test(text), 'guard elbow');
  assert.ok(text.includes('┄▶') || /┄[^\n]*▶/.test(text), 'dashed guard into its card');
  // Semantic markers and state machine badges.
  for (const mark of ['✓ AI 改完待确认', '! 待办已更新', '◇ 标给 AI 改', '↺ 首页', '◌', '+3', '3路']) assert.ok(text.includes(mark), `marker ${mark}`);
  const wider = plain(view(journeyScene(140, 30, 'open-map'), 140, 30, false, 0, 0)).join('\n');
  assert.ok(wider.includes('⟳'), 'inline marker');
  assert.ok(text.includes('还没有图') && text.includes('想改一处'), 'edge labels');
  // Neighbors: → first child on the main path, ← parent, ↑/↓ siblings.
  assert.equal(neighborOf(scene, 'open-map', 'right'), 'ask-map');
  assert.equal(neighborOf(scene, 'mark-change', 'right'), 'done');
  assert.equal(neighborOf(scene, 'done', 'left'), 'mark-change');
  assert.equal(neighborOf(scene, 'search', 'up'), 'ask-map');
  assert.equal(neighborOf(scene, 'search', 'down'), 'mark-change');
  assert.equal(neighborOf(scene, 'done', 'down'), 'conflict');
  // Hit rects match cards.
  for (const h of out.hits) {
    const c = cards.get(h.target.id);
    assert.deepEqual([h.x, h.y, h.width, h.height], [c.x, c.y, c.width, c.height]);
  }
  // Collapse: descendants disappear, the card shows how many are hidden.
  const folded = journeyScene(140, 18, 'mark-change', ['mark-change']);
  const fIds = folded.cards.map((c) => c.id);
  assert.ok(!fIds.includes('done') && !fIds.includes('conflict') && !fIds.includes('demo-write'), 'children hidden');
  assert.ok(plain(view(folded, 140, 18, false, 0, 0)).join('\n').includes('◇ 标给 AI 改 ▸3'), 'hidden count');
  assert.equal(folded.cards.length, journey.nodes.length - 3);
  const keyFold = buildJourneyScene({ snapshot, board: journey, collapsedIds: new Set(['journey:mark-change']), viewportWidth: 140, viewportHeight: 18 });
  assert.equal(keyFold.cards.length, journey.nodes.length - 3, 'board:node keys fold too');
  const top = journeyScene(140, 18, undefined, ['open-map']);
  assert.equal(top.cards.length, 1, 'folding the root hides everything below it');
  // Narrow pane (< 64): vertical card stream with ▼ links.
  const narrow = journeyScene(56, 22, 'search');
  const nOut = view(narrow, 56, 22, false, 0, 0);
  const nText = plain(nOut).join('\n');
  assert.ok(nText.includes('▼'), 'vertical links');
  const nc = narrow.cards;
  for (let i = 1; i < nc.length; i++) assert.ok(nc[i].y > nc[i - 1].y, 'cards flow downward');
  assert.ok(nc.every((c) => c.x + c.width <= 56), 'no card wider than the pane');
  assert.equal(neighborOf(narrow, 'search', 'up'), 'ask-map');
  assert.equal(neighborOf(narrow, 'search', 'down'), 'mark-change');
  assert.equal(neighborOf(narrow, 'done', 'left'), 'mark-change');
  const narrowGuard = plain(view(journeyScene(56, 40, 'open-map'), 56, 40, false, 0, 0)).join('\n');
  assert.ok(narrowGuard.includes('┆▼'), 'guard link in the narrow stream');
  // The breakpoint is exactly 64: below it every card starts on its own rows; at 64 the
  // root and its first child share a row (left-to-right tree).
  const stacked = journeyScene(63, 16).cards;
  for (let i = 1; i < stacked.length; i++) assert.ok(stacked[i].y >= stacked[i - 1].y + stacked[i - 1].height, '63 cols stacks');
  const tree = journeyScene(64, 16).cards;
  const rootCard = tree.find((c) => c.id === 'open-map');
  const firstChild = tree.find((c) => c.id === 'ask-map');
  assert.equal(firstChild.y, rootCard.y, '64 cols lays out left to right');
  assert.ok(firstChild.x > rootCard.x + rootCard.width);
  // Camera follows the selection down the narrow stream.
  const deep = journeyScene(56, 12, 'demo-write');
  const dOut = view(deep, 56, 12);
  const dc = deep.cards.find((c) => c.id === 'demo-write');
  assert.ok(dOut.scrollY > 0 && dc.y >= dOut.scrollY && dc.y + dc.height <= dOut.scrollY + 12, 'selected card in view');
  pass('buildJourneyScene: left-to-right tree, shared trunk, guard elbows, markers, collapse, narrow vertical stream');
}

// ---- 4. Work white-box -----------------------------------------------------------------------------
{
  for (const [W, H] of [[140, 16], [180, 22], [120, 16], [100, 14], [80, 18], [60, 18], [48, 14]])
    for (const expanded of [false, true])
      for (const focusedId of [undefined, 'run:run-0', 'phase:2', M1, 'expand_spans', 'module:999', 'phase:9'])
        bounded(view(workScene(W, H, { spansExpanded: expanded, focusedId }), W, H, true), W, H, `work ${W}x${H} ${expanded} ${focusedId}`);
  const scene = workScene(140, 16, { focusedId: 'phase:1' });
  const out = view(scene, 140, 16, false, 0, 0);
  const lines = plain(out);
  const text = lines.join('\n');
  // Run pills on top, phase boxes below, then the conclusion and module pills.
  assert.ok(lines[0].includes('Claude Code') && lines[0].includes('Codex'), 'run pills');
  assert.ok(/╭─ ① 调研 ✓ ─+╮/.test(text), 'boxed phase ① with its title in the top border');
  assert.ok(text.includes('┏━ ② 改造 ●'), 'selected phase is bold');
  assert.ok(text.includes('③ 验证 ·'), 'pending phase');
  // On the middle row of the track: `│──▶┃` (① → selected ②) and `┃──▶│` (② → ③).
  const trackRow = lines.find((l) => l.includes('读契约与类型'));
  assert.ok(/│──▶┃/.test(trackRow) && /┃──▶│/.test(trackRow), `phases joined by arrows: ${trackRow}`);
  assert.ok(text.includes(run.macro_summary), 'headline');
  for (const m of ['网页端 · 4 步', '项目管理 · 2 步', '标给 AI 改 · 1 步']) assert.ok(text.includes(m), m);
  assert.ok(text.includes('▸ 查看 3 条明细'), 'collapsed by default');
  assert.ok(!text.includes('读 canvasTypes.ts'), 'raw steps hidden');
  const open = plain(view(workScene(140, 16, { spansExpanded: true }), 140, 16, false, 0, 0)).join('\n');
  assert.ok(open.includes('▾ 收起 3 条明细') && open.includes('Read · 读 canvasTypes.ts') && open.includes('Bash · npm run test:tui-canvas'), 'expanded steps');
  // Hit targets, by kind, sit on the right glyphs.
  const kinds = out.hits.map((h) => h.target.kind);
  assert.equal(kinds.filter((k) => k === 'run').length, 2);
  assert.equal(kinds.filter((k) => k === 'phase').length, 3);
  assert.equal(kinds.filter((k) => k === 'module').length, 3);
  assert.equal(kinds.filter((k) => k === 'expand_spans').length, 1);
  for (const h of out.hits) {
    const first = cellAt(lines, h.x, h.y);
    if (h.target.kind === 'phase') assert.ok(['╭', '┏'].includes(first), `phase ${h.target.index} corner`);
    else assert.equal(first, '[', `${h.target.kind} pill bracket`);
    if (h.target.kind === 'module') {
      const m = run.touched_modules[h.target.index];
      assert.deepEqual([h.target.board_id, h.target.node_id], [m.board_id, m.node_id]);
      assert.ok(lines[h.y].slice(0).includes(m.title));
    }
    if (h.target.kind === 'run') assert.ok(['run-1', 'run-0'].includes(h.target.id));
  }
  const p1 = out.hits.find((h) => h.target.kind === 'phase' && h.target.index === 1);
  assert.equal(cellAt(lines, p1.x, p1.y), '┏');
  // Cards mirror the hits and navigate spatially.
  const ids = scene.cards.map((c) => c.id);
  for (const id of ['run:run-1', 'run:run-0', 'phase:0', 'phase:1', 'phase:2', M0, M1, M2, 'expand_spans']) assert.ok(ids.includes(id), id);
  assert.equal(scene.focusedId, 'phase:1');
  assert.equal(neighborOf(scene, 'phase:1', 'right'), 'phase:2');
  assert.equal(neighborOf(scene, 'phase:1', 'left'), 'phase:0');
  assert.equal(neighborOf(scene, M0, 'right'), M1);
  assert.ok(neighborOf(scene, 'phase:1', 'up').startsWith('run:'));
  assert.ok(/^(module:|expand_spans)/.test(neighborOf(scene, 'phase:1', 'down')));
  assert.ok(neighborOf(scene, M0, 'up').startsWith('phase:'));
  // Narrow: pills wrap, hits stay inside the pane.
  const narrow = view(workScene(60, 18, { focusedId: M2 }), 60, 18, false, 0, 0);
  bounded(narrow, 60, 18, 'narrow work');
  assert.ok(narrow.hits.some((h) => h.target.kind === 'module' && h.target.index === 2));
  // No runs, no phases.
  const none = buildWorkScene({ snapshot, runs: [], selectedPhaseIndex: 0, spansExpanded: false, viewportWidth: 80, viewportHeight: 10 });
  bounded(view(none, 80, 10), 80, 10, 'no runs');
  assert.ok(plain(view(none, 80, 10)).join('\n').includes('尚无运行记录'));
  const bare = buildWorkScene({ snapshot, runs: [run2], selectedPhaseIndex: 0, spansExpanded: false, viewportWidth: 80, viewportHeight: 10 });
  const bareText = plain(view(bare, 80, 10)).join('\n');
  assert.ok(bareText.includes('等待首个工作阶段') && bareText.includes('未关联地图模块'));
  pass('buildWorkScene: run pills, boxed phase track, headline, module pills, collapsed/expanded steps, hit targets');
}

// ---- 5. Text policy, focus and a Layout A preview -------------------------------------------------
{
  for (const file of ['cli/src/tui/canvas.ts', 'cli/src/tui/layout.ts']) {
    const src = readFileSync(`${root}${file}`, 'utf8');
    for (const word of BANNED) assert.ok(!src.includes(word), `${file} contains a banned term`);
  }
  // Project text with those words is shown verbatim on all three views.
  const words = BANNED;
  const wordy = {
    ...arch,
    nodes: arch.nodes.map((x, i) => (i < words.length ? { ...x, title: words[i], short_title: undefined, spec: undefined } : x)),
    edges: arch.edges.map((e, i) => (i === 0 ? { ...e, label: words[0] } : e)),
  };
  const wordyText = plain(view(archScene(180, 22, 'repo', wordy), 180, 22)).join('\n');
  for (const w of words) assert.ok(wordyText.includes(w), `arch shows ${w} verbatim`);
  const wordyJourney = { ...journey, nodes: journey.nodes.map((x, i) => (i < 3 ? { ...x, title: words[i], short_title: undefined } : x)) };
  const jText = plain(buildJourneyScene({ snapshot, board: wordyJourney, collapsedIds: new Set(), viewportWidth: 180, viewportHeight: 30 }).render({ width: 180, height: 30, scrollX: 0, scrollY: 0, color: false })).join('\n');
  for (const w of words.slice(0, 3)) assert.ok(jText.includes(w), `journey shows ${w}`);
  const wordyRun = { ...run, macro_summary: words.join('、'), touched_modules: [{ ...run.touched_modules[0], title: words[3] }] };
  const wText = plain(buildWorkScene({ snapshot, runs: [wordyRun], selectedPhaseIndex: 0, spansExpanded: false, viewportWidth: 180, viewportHeight: 12 }).render({ width: 180, height: 12, scrollX: 0, scrollY: 0, color: false })).join('\n');
  for (const w of words) assert.ok(wText.includes(w), `work shows ${w}`);
  // Hostile project text cannot inject controls or reorder the line.
  const hostile = { ...arch, nodes: arch.nodes.map((x, i) => (i ? x : { ...x, title: '\x1b[2J\x1b]0;x\x07恶意‮反向\tTab' })) };
  const hOut = view(archScene(140, 16, 'canvas', hostile), 140, 16, true);
  bounded(hOut, 140, 16, 'hostile');
  assert.ok(!hOut.lines.join('').includes('\x1b[2J') && !hOut.lines.join('').includes('‮') && !hOut.lines.join('').includes('\x07'));
  assert.ok(plain(hOut).join('\n').includes('恶意反向'));
  // Smooth camera: moving one card at a time never jumps more than one card width.
  const wide = archScene(60, 20, 'canvas');
  let cam = { scrollX: 0, scrollY: 0 };
  let id = 'canvas';
  for (const dir of ['right', 'right', 'right', 'left', 'left', 'left']) {
    id = neighborOf(wide, id, dir) ?? id;
    const s = archScene(60, 20, id);
    const next = focusScroll(s, 60, 20, cam.scrollX, cam.scrollY);
    const c = s.cards.find((x) => x.id === id);
    assert.ok(c.x >= next.scrollX && c.x + c.width <= next.scrollX + 60, `${id} visible after ${dir}`);
    assert.ok(Math.abs(next.scrollX - cam.scrollX) <= c.width + 16, `no jump: ${cam.scrollX} → ${next.scrollX}`);
    assert.ok(next.scrollX >= 0 && next.scrollX <= Math.max(0, s.worldWidth - 60));
    cam = next;
  }
  // Staying put when the card is already visible.
  const still = archScene(140, 16, 'projects');
  assert.deepEqual(focusScroll(still, 140, 16, 0, 0), { scrollX: 0, scrollY: 0 });
  assert.deepEqual(focusScroll(still, 140, 16, -9, 99), { scrollX: 0, scrollY: 0 }, 'clamped');
  const tiny = archScene(48, 14, 'storage');
  for (const [px, py] of [[0, 0], [999, 999], [-1, -1]]) {
    const r = focusScroll(tiny, 48, 14, px, py);
    assert.ok(r.scrollX >= 0 && r.scrollX <= Math.max(0, tiny.worldWidth - 48) && r.scrollY >= 0 && r.scrollY <= Math.max(0, tiny.worldHeight - 14));
  }
  assert.deepEqual(focusScroll(tiny, 0, 0, 5, 5), { scrollX: Math.min(5, tiny.worldWidth), scrollY: Math.min(5, tiny.worldHeight) });
  pass('text policy (0 banned terms in canvas/layout, project text verbatim, hostile text neutralised), smooth clamped camera');

  const preview = archScene(140, 16, 'projects');
  console.log('\n系统架构 140×16 预览（选中：项目管理）');
  console.log('┌' + '─'.repeat(140) + '┐');
  console.log(show(view(preview, 140, 16)));
  console.log('└' + '─'.repeat(140) + '┘');
  console.log('\n用户全流程 140×18 预览（选中：标给 AI 改）');
  console.log(show(view(journeyScene(140, 18, 'mark-change'), 140, 18, false, 0, 0)));
  console.log('\n工作白盒 140×10 预览');
  console.log(show(view(workScene(140, 10, { focusedId: 'phase:1' }), 140, 10, false, 0, 0)));
}

// ---- 6. Regressions from the T-1228-15 review -----------------------------------------------------
{
  const snap0 = (boards = {}, runs = [], extra = {}) => ({ ...snapshot, boards, runs, requests: [], live_activity: null, node_freshness: {}, ...extra });
  const archOf = (nodes, edges) => ({ board_id: 'b', title: 'b', dimension: 'architecture', view_mode: 'architecture', nodes, edges });
  const L1 = (id, layer, extra = {}) => ({ id, title: id, layer, ...extra });
  const reachAll = (scene) => {
    for (const start of scene.cards) {
      const seen = new Set([start.id]);
      const queue = [start.id];
      while (queue.length) {
        const id = queue.shift();
        for (const dir of ['left', 'right', 'up', 'down']) {
          const to = neighborOf(scene, id, dir);
          if (to && !seen.has(to)) seen.add(to), queue.push(to);
        }
      }
      assert.equal(seen.size, scene.cards.length, `all cards reachable from ${start.id}`);
    }
  };
  /** Follows a drawn connector from (x, y) through line glyphs; returns the arrow it ends on. */
  const DIRS = { '─': 'lr', '┄': 'lr', '│': 'ud', '┆': 'ud', '╭': 'dr', '╮': 'dl', '╰': 'ur', '╯': 'ul', '├': 'udr', '┤': 'udl', '┬': 'dlr', '┴': 'ulr', '┼': 'udlr', '└': 'ur', '┘': 'ul', '┌': 'dr', '┐': 'dl' };
  const STEP = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] };
  const BACK = { u: 'd', d: 'u', l: 'r', r: 'l' };
  const trace = (lines, x, y, from) => {
    for (let i = 0; i < 500; i++) {
      let ch = cellAt(lines, x, y);
      if ('▶◀▼▲'.includes(ch)) return { ch, x, y };
      // An edge label sits on a horizontal run: carry on in the same direction across it.
      if (!DIRS[ch] && (from === 'l' || from === 'r') && ch !== ' ') {
        const dx = from === 'l' ? 1 : -1;
        let k = 0;
        while (k < 40 && !DIRS[cellAt(lines, x, y)] && cellAt(lines, x, y) !== ' ') {
          x += dx;
          k++;
        }
        ch = cellAt(lines, x, y);
        if ('▶◀▼▲'.includes(ch)) return { ch, x, y };
      }
      const arms = DIRS[ch];
      if (!arms) return { ch, x, y, broken: true };
      // Straight through at junctions, otherwise the only other arm.
      const straight = BACK[from];
      const next = arms.includes(straight) && arms.length > 2 ? straight : [...arms].find((a) => a !== from);
      if (!next) return { ch, x, y, broken: true };
      x += STEP[next][0];
      y += STEP[next][1];
      from = BACK[next];
    }
    return { broken: true };
  };

  /**
   * Every arrow reachable from (x, y), entered from side `from`, through cells whose arms
   * connect (a horizontal label is crossed like a plain line). Returns "x,y" keys.
   */
  const reachableArrows = (lines, x0, y0, from0) => {
    const arrows = new Set();
    const seen = new Set();
    const queue = [[x0, y0, from0]];
    while (queue.length) {
      let [x, y, from] = queue.shift();
      const key = `${x},${y},${from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let ch = cellAt(lines, x, y);
      if ('▶◀▼▲'.includes(ch)) {
        arrows.add(`${x},${y}`);
        continue;
      }
      if (!DIRS[ch] && (from === 'l' || from === 'r') && ch !== ' ') {
        // Label text on a horizontal run.
        const dx = from === 'l' ? 1 : -1;
        queue.push([x + dx, y, from]);
        continue;
      }
      const arms = DIRS[ch];
      if (!arms || !arms.includes(from)) continue;
      for (const a of arms) if (a !== from) queue.push([x + STEP[a][0], y + STEP[a][1], BACK[a]]);
    }
    return arrows;
  };

  // P0-1: module cards keep their identity when the server reorders touched_modules.
  {
    const runA = { ...run, id: 'run:1/a' };
    const reordered = { ...runA, touched_modules: [runA.touched_modules[1], runA.touched_modules[2], runA.touched_modules[0]] };
    const focus = mid('run:1/a', 'live', 'canvas');
    for (const r of [runA, reordered]) {
      const sc = buildWorkScene({ snapshot, runs: [r, run2], selectedRunId: r.id, selectedPhaseIndex: 0, focusedId: focus, spansExpanded: false, viewportWidth: 140, viewportHeight: 16 });
      assert.equal(sc.focusedId, focus, 'focus follows the same module');
      const card = sc.cards.find((c) => c.id === focus);
      const out = sc.render({ width: 140, height: 16, scrollX: 0, scrollY: 0, color: false });
      const hit = out.hits.find((h) => h.x === card.x && h.y === card.y);
      assert.deepEqual([hit.target.kind, hit.target.board_id, hit.target.node_id], ['module', 'live', 'canvas'], 'hit under the focused card is that module');
      assert.equal(hit.target.index, r.touched_modules.findIndex((m) => m.node_id === 'canvas'), 'index is this frame’s position');
      assert.ok(cellAt(plain(out), card.x, card.y) === '▸' && plain(out)[card.y].includes('网页端'), 'focus marker on that pill');
    }
    // Duplicate (board, node) in one run: second occurrence gets #2, ids stay unique.
    const dup = { ...run, touched_modules: [...run.touched_modules, { ...run.touched_modules[0], span_count: 9 }] };
    const dsc = buildWorkScene({ snapshot, runs: [dup], selectedRunId: 'run-1', selectedPhaseIndex: 0, spansExpanded: false, viewportWidth: 180, viewportHeight: 16 });
    const mods = dsc.cards.filter((c) => c.id.startsWith('module:')).map((c) => c.id);
    assert.deepEqual(mods, [M0, M1, M2, mid('run-1', 'live', 'canvas', 2)]);
    assert.equal(new Set(dsc.cards.map((c) => c.id)).size, dsc.cards.length, 'card ids unique');
    // Separators in ids are encoded, so `run:1/a` cannot be confused with another tuple.
    assert.equal(mid('a:b', 'c', 'd'), 'module:a%3Ab:c:d');
  }

  // P1-1: a long edge that skips a column never makes the middle column unreachable.
  {
    // The review case: three layers, input A, B, C, only A → C. B sits between them.
    {
      const nodes = ['A', 'B', 'C'].map((id) => L1(id, { A: '1-ui', B: '2-api', C: '3-db' }[id]));
      const sc = archScene(100, 14, 'A', archOf(nodes, [{ source: 'A', target: 'C' }]));
      const by = new Map(sc.cards.map((c) => [c.id, c]));
      assert.deepEqual([by.get('A').col, by.get('B').col, by.get('C').col], [0, 1, 2], 'three columns');
      assert.equal(neighborOf(sc, 'A', 'right'), 'B', '→ steps into the adjacent column');
      assert.equal(neighborOf(sc, 'C', 'left'), 'B', '← steps into the adjacent column');
      reachAll(sc);
    }
    // Any input order and any edge that skips columns: ←/→ only ever move one column.
    for (const order of [['A', 'B', 'C'], ['C', 'B', 'A'], ['B', 'A', 'C'], ['A', 'C', 'B']])
      for (const edges of [[{ source: 'A', target: 'C' }], [{ source: 'C', target: 'A' }], [{ source: 'A', target: 'C' }, { source: 'B', target: 'C' }]]) {
        const nodes = order.map((id) => L1(id, { A: '1-ui', B: '2-api', C: '3-db' }[id]));
        const sc = archScene(100, 14, 'A', archOf(nodes, edges));
        for (const c of sc.cards) {
          const r = sc.cards.find((o) => o.id === c.neighbors.right);
          const l = sc.cards.find((o) => o.id === c.neighbors.left);
          if (r) assert.equal(r.col, c.col + 1, `${order} ${JSON.stringify(edges)}: ${c.id} → one column`);
          if (l) assert.equal(l.col, c.col - 1, `${order} ${JSON.stringify(edges)}: ${c.id} ← one column`);
          const hasRight = sc.cards.some((o) => o.col === c.col + 1);
          assert.equal(!!r, hasRight, `${c.id} has → exactly when a column exists to the right`);
        }
        reachAll(sc);
      }
    // In the adjacent column, a connected card still wins over a nearer unconnected one.
    const sc = archScene(140, 18, 'a', archOf([L1('a', '1'), L1('x', '2'), L1('y', '2')], [{ source: 'a', target: 'y' }]));
    assert.equal(neighborOf(sc, 'a', 'right'), 'y');
    reachAll(archScene(140, 18, 'canvas'));
  }

  // P1-2: back edges and same-column bypasses are continuous and point the right way.
  {
    // A ⇄ B at the same height: forward ▶ into B, return lane one row below the bottom
    // borders, leaving A... B's bottom and entering A's bottom with ▲.
    const ab = archScene(80, 10, 'A', archOf([L1('A', 'l1'), L1('B', 'l2')], [{ source: 'A', target: 'B', label: '调用' }, { source: 'B', target: 'A', label: '回调' }]));
    const out = plain(view(ab, 80, 10, false, 0, 0));
    const A = ab.cards.find((c) => c.id === 'A'),
      B = ab.cards.find((c) => c.id === 'B');
    assert.ok(A.col < B.col, 'A before B (cycle cut in input order)');
    const bottomRow = A.y + A.height - 1;
    assert.ok(out[bottomRow + 1].includes('▲') && out[bottomRow + 1].includes('│'), `ports on the row under the cards: ${out[bottomRow + 1]}`);
    assert.ok(out[bottomRow + 2].includes('回调') && /╰─+回调─+╯/.test(out[bottomRow + 2]), `return lane below the ports: ${out[bottomRow + 2]}`);
    const up = out[bottomRow + 1].indexOf('▲');
    assert.ok(up > A.x && up < A.x + A.width, '▲ under A');
    const leaveB = [...out[bottomRow + 1]].findIndex((ch, i) => ch === '│' && i > B.x && i < B.x + B.width);
    assert.ok(leaveB > 0, 'leaves from under B');
    // Walk down from the cell under B's bottom border (entered from above, i.e. from B).
    const end = trace(out, leaveB, bottomRow + 2, 'u');
    assert.deepEqual([end.ch, end.broken], ['▲', undefined], 'B → A traces continuously to ▲');
    assert.equal(cellAt(out, B.x - 1, B.y + 1), '▶', 'forward edge still enters B with ▶');
    // Back edge with cards below both ends: it goes round, never through a card.
    const four = archScene(80, 14, 'B', archOf([L1('A', 'l1'), L1('a', 'l1'), L1('B', 'l2'), L1('b', 'l2')], [{ source: 'A', target: 'B' }, { source: 'a', target: 'b' }, { source: 'B', target: 'A', label: '回写' }]));
    const f = plain(view(four, 80, 14, false, 0, 0));
    for (const c of four.cards) {
      for (let y = c.y + 1; y < c.y + c.height - 1; y++)
        for (let x = c.x + 1; x < c.x + c.width - 1; x++) assert.ok(!'─│╭╮╰╯├┤┬┴┼'.includes(cellAt(f, x, y)) || cellAt(f, x, y) === ' ', `no line inside ${c.id}`);
    }
    assert.ok(f.join('\n').includes('回写'), 'back edge label kept');
    const Bc = four.cards.find((c) => c.id === 'B'),
      Ac = four.cards.find((c) => c.id === 'A');
    const startX = [...f[Bc.y + Bc.height]].findIndex((ch, i) => ch === '╰' && i > Bc.x && i < Bc.x + Bc.width);
    assert.ok(startX > 0, `B's bottom port: ${f[Bc.y + Bc.height]}`);
    const e2 = trace(f, startX, Bc.y + Bc.height, 'u');
    assert.equal(e2.ch, '◀', 'enters A from the side');
    assert.deepEqual([e2.x, e2.y], [Ac.x + Ac.width, Ac.y + 1], 'arrow sits right of A, on its title row');
    // Same-column deploy/guard: dashed side loop with its label; a plain call stays one arrow.
    for (const kind of ['deploy', 'guard']) {
      const sc = archScene(60, 10, 'A', archOf([L1('A', 'l1'), L1('B', 'l1')], [{ source: 'A', target: 'B', label: '部署', kind }]));
      const t = plain(view(sc, 60, 10, false, 0, 0));
      const text = t.join('\n');
      assert.ok(text.includes('┆') && text.includes('┄') && text.includes('部署') && text.includes('◀'), `${kind} keeps dashes, label and arrow:\n${text}`);
      const Bs = sc.cards.find((c) => c.id === 'B');
      assert.equal(cellAt(t, Bs.x + Bs.width, Bs.y + 1), '◀');
    }
    const plainCall = plain(view(archScene(60, 10, 'A', archOf([L1('A', 'l1'), L1('B', 'l1')], [{ source: 'A', target: 'B' }])), 60, 10, false, 0, 0)).join('\n');
    assert.ok(plainCall.includes('▼') && !plainCall.includes('┆'), 'plain neighbour call stays a single ▼');
  }

  // P1-3: merge edges survive, and folding one branch never hides a step another branch reaches.
  {
    const jb = (first) => {
      const [p, q] = first === 'A' ? ['A', 'B'] : ['B', 'A'];
      return {
        board_id: 'j', title: 'j', dimension: 'journey', view_mode: 'tree',
        nodes: [{ id: 'R', title: '入口' }, { id: 'A', title: '路径甲' }, { id: 'B', title: '路径乙' }, { id: 'C', title: '汇合结果', kind: 'outcome' }, { id: 'D', title: '甲独有' }],
        edges: [{ source: 'R', target: p }, { source: 'R', target: q }, { source: p, target: 'C', label: `${p}到` }, { source: q, target: 'C', label: `${q}到` }, { source: 'A', target: 'D' }],
      };
    };
    for (const first of ['A', 'B'])
      for (const W of [100, 50]) {
        const js = (fold) => buildJourneyScene({ snapshot: snap0(), board: jb(first), selectedId: 'R', collapsedIds: new Set(fold), viewportWidth: W, viewportHeight: 24 });
        const ids = (sc) => sc.cards.map((c) => c.id).sort().join(',');
        assert.equal(ids(js([])), 'A,B,C,D,R', `${first} ${W}: all visible`);
        assert.equal(ids(js(['A'])), 'A,B,C,R', `${first} ${W}: fold A hides only D`);
        assert.equal(ids(js(['B'])), 'A,B,C,D,R', `${first} ${W}: fold B hides nothing`);
        assert.equal(ids(js(['A', 'B'])), 'A,B,R', `${first} ${W}: fold both hides C and D`);
        const txt = (fold) => plain(view(js(fold), W, 24, false, 0, 0)).join('\n');
        assert.ok(txt(['A']).includes('路径甲 ▸1'), `${first} ${W}: A counts only D`);
        // `▸` with no number: folded, but its only child C is still reached through A.
        assert.ok(/路径乙 +▸(?!\d)/.test(txt(['B'])), `${first} ${W}: B hides nothing reachable elsewhere`);
        // Both folded: C and D are hidden; C is shared, so it is counted once (under whichever
        // folded step comes first in tree order). The badges add up to 2, never 3.
        const both = txt(['A', 'B']);
        const counts = [...both.matchAll(/路径[甲乙] +▸(\d*)/g)].map((m) => Number(m[1] || 0));
        assert.equal(counts.length, 2, `${first} ${W}: both folded steps show ▸`);
        assert.equal(counts.reduce((a, b) => a + b, 0), 2, `${first} ${W}: C counted once (${counts})`);
        const sc = js([]);
        assert.ok(sc.render({ width: W, height: 24, scrollX: 0, scrollY: 0, color: false }).hits.some((h) => h.target.id === 'C'), 'C stays clickable');
        if (W >= 64) {
          // Both ways into C are drawn: two arrows end at C's left edge row, one per branch label.
          const t = plain(view(sc, W, 24, false, 0, 0));
          const C = sc.cards.find((c) => c.id === 'C');
          assert.equal(cellAt(t, C.x - 1, C.y + 1), '▶');
          assert.ok(t.join('\n').includes('A到') || t.join('\n').includes('B到'));
          // A merge may join an existing trunk at a junction, so check connectivity: from
          // each source's right port, C's arrow is reachable through connected line cells.
          for (const src of ['A', 'B']) {
            const S = sc.cards.find((c) => c.id === src);
            const reached = reachableArrows(t, S.x + S.width, S.y + 1, 'l');
            assert.ok(reached.has(`${C.x - 1},${C.y + 1}`), `${src} → C is connected to C's arrow`);
          }
        } else {
          assert.ok(plain(view(sc, W, 24, false, 0, 0)).join('\n').includes('也来自'), 'narrow names the second way in');
        }
      }
  }

  // P1-4: the keyboard focus is visible on its own, in plain text and in color.
  {
    const base = { snapshot, runs: [run, run2], selectedRunId: 'run-1', selectedPhaseIndex: 1, spansExpanded: false, viewportWidth: 140, viewportHeight: 16 };
    const frames = ['phase:1', 'run:run-1', 'run:run-0', 'phase:2', M1, 'expand_spans'].map((focusedId) => {
      const sc = buildWorkScene({ ...base, focusedId });
      return { focusedId, sc, out: view(sc, 140, 16, false, 0, 0), color: view(sc, 140, 16, true, 0, 0) };
    });
    // Every focus produces a different frame, in both modes.
    assert.equal(new Set(frames.map((f) => f.out.lines.join('\n'))).size, frames.length, 'plain frames differ by focus');
    assert.equal(new Set(frames.map((f) => f.color.lines.join('\n'))).size, frames.length, 'color frames differ by focus');
    for (const f of frames) {
      const card = f.sc.cards.find((c) => c.id === f.focusedId);
      const lines = plain(f.out);
      if (card.height === 1) {
        assert.equal(cellAt(lines, card.x, card.y), '▸', `${f.focusedId} left marker`);
        assert.equal(cellAt(lines, card.x + card.width - 1, card.y), '◂', `${f.focusedId} right marker`);
      } else {
        const corner = cellAt(lines, card.x, card.y);
        assert.ok(corner === '┌' || (corner === '┏' && cellAt(lines, card.x + 1, card.y + 1) === '▸'), `${f.focusedId} phase focus frame`);
      }
      // Exactly one focus marker pair on the canvas.
      assert.equal(lines.join('').split('◂').length - 1, card.height === 1 ? 1 : 0, `${f.focusedId} one ◂`);
    }
    // Shown run and phase are unchanged by focus (Enter/click switches, not arrows).
    const onOther = frames.find((f) => f.focusedId === 'run:run-0');
    const pl = plain(onOther.out);
    assert.ok(pl[0].includes('▸ ✓ Codex') && pl[0].startsWith('[ ● Claude Code'), 'run-1 still shown, run-0 focused');
    assert.ok(pl.join('\n').includes('┏━ ② 改造'), 'shown phase stays bold');
    assert.ok(pl.join('\n').includes(run.macro_summary), 'headline is still the shown run');
    // Width does not change with focus, so hit rects stay put.
    const w = (f) => f.sc.cards.map((c) => `${c.id}:${c.x},${c.y},${c.width}`).join('|');
    assert.equal(new Set(frames.map(w)).size, 1, 'focus never moves cards');
  }

  // P1-5: a focus id that no longer exists falls back to the shown phase or run.
  {
    const two = { ...run, phases: run.phases.slice(0, 2) };
    const sc = buildWorkScene({ snapshot, runs: [two, run2], selectedRunId: 'run-1', selectedPhaseIndex: 2, focusedId: 'phase:2', spansExpanded: false, viewportWidth: 140, viewportHeight: 16 });
    assert.equal(sc.focusedId, 'phase:1', 'clamped phase');
    const gone = buildWorkScene({ snapshot, runs: [run, run2], selectedRunId: 'run-1', selectedPhaseIndex: 0, focusedId: mid('run-1', 'live', 'vanished'), spansExpanded: false, viewportWidth: 140, viewportHeight: 16 });
    assert.equal(gone.focusedId, 'phase:0', 'vanished module → shown phase');
    const noPhases = buildWorkScene({ snapshot, runs: [run, run2], selectedRunId: 'run-0', selectedPhaseIndex: 3, focusedId: M1, spansExpanded: false, viewportWidth: 140, viewportHeight: 16 });
    assert.equal(noPhases.focusedId, 'run:run-0', 'no phases → shown run, not cards[0]');
    assert.notEqual(noPhases.focusedId, noPhases.cards[0].id);
    for (const bad of [undefined, '', 'module:0', 'node:x', 'phase:-1', 'phase:1.5', 'run:missing']) {
      const s = buildWorkScene({ snapshot, runs: [run, run2], selectedRunId: 'run-1', selectedPhaseIndex: 2, focusedId: bad, spansExpanded: false, viewportWidth: 140, viewportHeight: 16 });
      assert.equal(s.focusedId, 'phase:2', `fallback for ${bad}`);
    }
  }

  // P2-1: on a shared trunk the selected edge keeps its own verb.
  {
    const board = archOf([L1('A', 'l1'), L1('B', 'l2'), L1('b', 'l2')], [{ source: 'A', target: 'B', label: '调用' }, { source: 'A', target: 'b', label: '部署', kind: 'deploy' }]);
    for (const sel of ['b', 'B']) {
      const sc = archScene(80, 12, sel, board);
      const text = view(sc, 80, 12, true, 0, 0).lines.join('\n');
      const verb = sel === 'b' ? '部署' : '调用';
      assert.ok(text.includes(`\x1b[96m${verb}`), `${sel}: bright label is ${verb}`);
      assert.ok(!text.includes(`\x1b[96m${sel === 'b' ? '调用' : '部署'}`), `${sel}: the other verb is not bright`);
    }
  }

  // P2-2: labels are judged after cleaning; no false cuts, no half surrogate pairs.
  {
    const { labelText } = await import('../cli/dist/cli/tui/layout.js');
    const w = BANNED[5];
    assert.equal(labelText(`\x1b[31m${w}\x1b[0m`, 10), w, 'SGR-wrapped label kept whole');
    assert.equal(labelText(`\x1b[31m${BANNED[0]}\x1b[0m`, 10), BANNED[0]);
    assert.equal(labelText('开\t🚀', 10), '开 🚀');
    assert.equal(labelText('  调用  ', 4), '调用');
    for (let room = 2; room <= 12; room++) {
      const t = labelText('开\t🚀发布到生产环境', room);
      assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(t), `no lone high surrogate at ${room}: ${JSON.stringify(t)}`);
      assert.ok(displayWidth(t) <= room, `fits ${room}`);
    }
    const board = archOf([L1('A', 'l1'), L1('B', 'l2')], [{ source: 'A', target: 'B', label: `\x1b[31m${w}\x1b[0m` }]);
    assert.ok(plain(view(archScene(100, 10, 'A', board), 100, 10)).join('\n').includes(w), 'drawn verbatim on the edge');
  }

  // P2-3: ↑/↓ between bands stop at the nearest line first.
  {
    const sc = workScene(60, 24, {});
    const lines = (ids) => ids.map((id) => sc.cards.find((c) => c.id === id).y);
    const firstModuleLine = Math.min(...sc.cards.filter((c) => c.id.startsWith('module:') || c.id === 'expand_spans').map((c) => c.y));
    for (const p of ['phase:0', 'phase:1', 'phase:2']) {
      const down = neighborOf(sc, p, 'down');
      assert.equal(lines([down])[0], firstModuleLine, `${p} ↓ lands on the first module line, not ${down}`);
    }
    const second = sc.cards.find((c) => c.y > firstModuleLine && (c.id.startsWith('module:') || c.id === 'expand_spans'));
    assert.ok(second, 'fixture wraps to a second line at 60 cols');
    assert.equal(lines([neighborOf(sc, second.id, 'up')])[0], firstModuleLine, 'second line ↑ goes to the first');
    const phaseRow = sc.cards.find((c) => c.id === 'phase:0').y;
    assert.equal(lines([neighborOf(sc, sc.cards.find((c) => c.y === firstModuleLine).id, 'up')])[0], phaseRow);
  }

  // P2-4: a guard-only parent keeps its own row; branch counts are not drill-down counts.
  {
    const g = { board_id: 'j', title: 'j', dimension: 'journey', view_mode: 'tree', nodes: [{ id: 'E', title: '入口' }, { id: 'S', title: '旁路' }], edges: [{ source: 'E', target: 'S', label: '跳过', kind: 'guard' }] };
    const sc = buildJourneyScene({ snapshot: snap0(), board: g, selectedId: 'E', collapsedIds: new Set(), viewportWidth: 80, viewportHeight: 10 });
    const t = plain(view(sc, 80, 10, false, 0, 0));
    const E = sc.cards.find((c) => c.id === 'E'),
      S = sc.cards.find((c) => c.id === 'S');
    assert.ok(S.y > E.y, 'guard child below the parent row');
    assert.ok(!t[E.y + 1].includes('┄'), 'nothing dashed on the parent row');
    assert.ok(t.join('\n').includes('╰┄') && t.join('\n').includes('跳过'), 'dashed elbow from below');
    assert.equal(cellAt(t, S.x - 1, S.y + 1), '▶');
    const ftxt = plain(view(journeyScene(140, 18, 'mark-change'), 140, 18, false, 0, 0)).join('\n');
    assert.ok(ftxt.includes('◇ 标给 AI 改 3路'), 'expanded branch shows ways out');
    const ask = plain(view(journeyScene(140, 18, 'ask-map'), 140, 18, false, 0, 0)).join('\n');
    assert.ok(/让 AI 画图 +\+3/.test(ask) || ask.includes('+3'), 'drill-down count stays +N');
    assert.ok(!/\+\d路|▸\+/.test(ftxt), 'no mixed badges');
  }

  // P2-5: expanded steps show cleaned, wrapped input and output summaries.
  {
    const sp = { ...run, spans: [{ tool_name: 'Read', title: '读类型', status: 'ok', input_summary: `原始输入\t${'很长的路径/'.repeat(12)}\x1b[31m红\x1b[0m`, output_summary: '原始输出：87 行' }] };
    const closed = plain(view(buildWorkScene({ snapshot, runs: [sp], selectedRunId: 'run-1', selectedPhaseIndex: 0, spansExpanded: false, viewportWidth: 60, viewportHeight: 30 }), 60, 30, false, 0, 0)).join('\n');
    assert.ok(!closed.includes('原始输入') && !closed.includes('原始输出'), 'hidden while collapsed');
    const sc = buildWorkScene({ snapshot, runs: [sp], selectedRunId: 'run-1', selectedPhaseIndex: 0, spansExpanded: true, viewportWidth: 60, viewportHeight: 30 });
    const out = view(sc, 60, 30, false, 0, 0);
    bounded(out, 60, 30, 'span summaries');
    const open = plain(out);
    const inputLines = open.filter((l) => l.includes('很长的路径'));
    assert.ok(inputLines.length >= 2, 'long input wraps');
    assert.ok(open.join('\n').includes('输入 原始输入 很长') && open.join('\n').includes('输出 原始输出：87 行'), 'both summaries');
    assert.ok(open.join('\n').includes('红') && !out.lines.join('').includes('\x1b[31m'), 'SGR stripped, text kept');
  }

  // P2-6: color and plain output end at the same column.
  {
    const b = new CellBuffer(8, 2);
    b.text(0, 0, '中 a ', 'edge');
    b.text(0, 1, '[ ok ]  ', 'pillActive');
    const p = b.render({ width: 8, height: 2, scrollX: 0, scrollY: 0, color: false });
    const c = b.render({ width: 8, height: 2, scrollX: 0, scrollY: 0, color: true });
    assert.deepEqual(c.map(stripAnsi), p, 'same visible text');
    assert.deepEqual(p, ['中 a', '[ ok ]']);
    for (const l of c) assert.ok(l.endsWith('\x1b[0m'), 'style closed');
    // Pill truncated at the window edge.
    const q = new CellBuffer(12, 1);
    q.text(0, 0, '[ 中文胶囊 ]', 'pill');
    for (const w of [3, 4, 5, 6, 7, 12])
      assert.equal(stripAnsi(q.render({ width: w, height: 1, scrollX: 0, scrollY: 0, color: true })[0]), q.render({ width: w, height: 1, scrollX: 0, scrollY: 0, color: false })[0], `pill at ${w}`);
  }

  // Everything above, at Layout A and narrow sizes, still bounded.
  for (const [W, H] of [[140, 18], [100, 14], [60, 24], [48, 14]]) {
    bounded(view(archScene(W, H, 'B', archOf([L1('A', 'l1'), L1('a', 'l1'), L1('B', 'l2'), L1('b', 'l2')], [{ source: 'B', target: 'A', label: '回写' }, { source: 'A', target: 'a', kind: 'guard', label: '旁路' }])), W, H, true), W, H, `p1-2 ${W}x${H}`);
    bounded(view(workScene(W, H, { focusedId: M1, spansExpanded: true }), W, H, true), W, H, `work ${W}x${H}`);
  }
  pass('T-1228-15 regressions: stable module ids, column reachability, back/same-column routes, merges and folding, work focus, label ownership and cleaning, band navigation, guard rows, span summaries, trailing spaces');
}

// ---- 7. Layout A: branch labels, card rows, and the six-phase strip ------------------------------
{
  const incoming = ['REST / WS', 'HTTPS + WS'];
  const outgoing = ['只读扫描', '发送事件', 'Z 服务', '工作记录'];
  const board = {
    ...arch,
    nodes: [n('a', 'Web', 'client'), n('b', 'CLI', 'client'), n('api', 'HTTP / WS', 'gateway'),
      ...outgoing.map((_, i) => n(`c${i}`, `模块 ${i}`, 'core')), n('db', '数据库', 'storage')],
    edges: [
      ...incoming.map((label, i) => ({ source: i ? 'b' : 'a', target: 'api', label })),
      ...outgoing.map((label, i) => ({ source: 'api', target: `c${i}`, label, kind: i === 1 ? 'guard' : 'call' })),
      { source: 'c0', target: 'db', label: '写入' },
    ],
  };
  for (const [W, H] of [[110, 16], [140, 18], [160, 20]]) {
    const sc = archScene(W, H, 'api', board);
    assert.equal(sc.worldWidth, W);
    const lines = plain(view(sc, W, H, false, 0, 0));
    const card = (id) => sc.cards.find((c) => c.id === id);
    const api = card('api');
    // Inspect the actual cells in each gap, not UTF-16 offsets into rows with CJK text.
    for (const [left, right, labels, ids] of [
      [card('a'), api, incoming, ['a', 'b']],
      [api, card('c0'), outgoing, ['c0', 'c1', 'c2', 'c3']],
    ]) {
      const x = left.x + left.width, gap = right.x - x;
      assert.ok(gap <= 22 && left.width <= 28);
      const trunks = new Set();
      for (let y = 1; y < sc.worldHeight; y++) {
        const cells = Array.from({ length: gap }, (_, i) => cellAt(lines, x + i, y));
        cells.forEach((ch, i) => { if (ch === '│' || ch === '┆') trunks.add(i); });
        const row = cells.filter((ch) => ch !== '\u0000wide-tail').join('');
        const i = ids.findIndex((id) => card(id).y + 1 === y);
        if (i >= 0) assert.ok(row.includes(labels[i]), `${W} missing ${labels[i]} on branch: ${row}`);
        assert.match(i < 0 ? row : row.replace(labels[i], ''), /^[ ─┄│┆╭╮╰╯┤├┼▶]*$/, `stray label: ${row}`);
        for (const ch of [cells[0], cells.at(-1)]) assert.match(ch, /^[ ─┄▶]$/, `label touching card: ${row}`);
      }
      assert.deepEqual([...trunks], [left === api ? 2 : gap - 3], `${W}: one trunk per fan`);
    }
  }
  // With no horizontal room the side fallback used to write through the target's corners.
  const tight = { ...board, nodes: board.nodes.slice(0, 3), edges: board.edges.slice(0, 2) };
  const small = archScene(31, 8, 'api', tight);
  const rows = plain(view(small, 31, 8, false, 0, 0));
  const target = small.cards.find((c) => c.id === 'api');
  for (const y of [target.y, target.y + target.height - 1]) {
    assert.equal(cellAt(rows, target.x - 1, y), ' ', `no side-label fragment: ${rows[y]}`);
  }
  const bypass = { ...board, nodes: board.nodes.slice(0, 2), edges: [{ source: 'a', target: 'b', label: '读' }] };
  assert.ok(!show(view(archScene(18, 10, 'a', bypass), 18, 10)).includes('读'), 'skip side labels in a three-cell slot');
  const loop = { ...board, edges: [...board.edges, { source: 'db', target: 'api', label: '回写' }],
    nodes: [...board.nodes, n('other', '其他', 'storage')] };
  assert.equal(archScene(140, 18, 'api', loop).worldWidth, 140, 'expansion leaves space for return lanes');
  pass('Layout A ARCH: 2→1 / 1→4 shared trunks, full branch labels, clear card margins');
}
{
  const parent = n('root', 'a very long title that will not fit', undefined,
    { child_board_id: 'canvas-flow', spec: { responsibility: '副标题说明' } });
  const board = { ...arch, nodes: [parent], edges: [] };
  const tall = archScene(140, 18, 'root', board);
  const lines = plain(view(tall, 140, 18));
  assert.equal(tall.cards[0].y, 0, 'rank-only map has no header row');
  assert.match(lines[1], /… +\+3 ┃$/);
  assert.ok(lines[2].includes('副标题说明'));
  const narrow = archScene(31, 12, 'root', { ...board, nodes: [parent, n('b', 'B')], edges: [{ source: 'root', target: 'b' }] });
  assert.match(plain(view(narrow, 31, 12))[2], /^┃ 副标… \+3 ┃/, 'right-aligned badge shares the subtitle row');
  pass('Layout A ARCH: no empty header, tall cards keep subtitles beside or below badges');
}
{
  const label = '点 Logo / 切维度';
  const board = { ...journey, nodes: [n('a', '首页'), n('b', 'B'.repeat(28))], edges: [{ source: 'a', target: 'b', label }] };
  const tree = (W) => buildJourneyScene({ snapshot, board, collapsedIds: new Set(), viewportWidth: W, viewportHeight: 18 });
  const wide = plain(view(tree(140), 140, 18))[1];
  assert.ok(wide.includes(label) && wide.includes('B'.repeat(28)), wide);
  assert.equal(tree(64).worldWidth, 64);
  pass('Layout A JOURNEY: wide labels and titles use available space');
}
{
  const phases = ['调研', '改造', '验证', '审阅', '执行', '其他'].map((title, i) => ({
    kind: ['explore', 'implement', 'verify', 'review', 'execute', 'other'][i], title, status: 'ok',
    summary: `${title}阶段的完整说明超过单个盒子的宽度`,
  }));
  phases[1].detail = '处理横向布局';
  const scene = (H, opts = {}) => workScene(140, H, { runs: [{ ...run, phases }], ...opts });
  const sc = scene(12);
  const out = view(sc, 140, 12, false, 0, 0);
  assert.equal(sc.worldWidth, 140);
  assert.equal(out.canScroll.right, false);
  const hits = out.hits.filter((h) => h.target.kind === 'phase');
  assert.equal(hits.length, 6);
  const widths = hits.map((h) => h.width);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, 'shrink the widest summaries first');
  const lines = plain(out);
  for (const [i, h] of hits.entries()) {
    assert.ok(lines[h.y].includes(`${'①②③④⑤⑥'[i]} ${phases[i].title} ✓`));
    assert.equal(cellAt(lines, h.x + h.width - 1, h.y), i === 1 ? '┓' : '╮');
  }
  const info = lines.indexOf('当前阶段 · 改造：处理横向布局');
  assert.ok(info > hits[1].y + 2 && info < lines.indexOf(run.macro_summary));
  const text = (H, opts) => plain(view(scene(H, opts), 140, H, false, 0, 0)).join('\n');
  assert.ok(text(18, { selectedPhaseIndex: 0 }).includes(`当前阶段 · 调研：${phases[0].summary}`));
  assert.ok(!text(11).includes('当前阶段') && !text(18, { spansExpanded: true }).includes('当前阶段'));
  phases[0].summary = run.macro_summary;
  assert.ok(!text(18, { selectedPhaseIndex: 0 }).includes('当前阶段'));
  pass('Layout A WORK: six complete boxes at 140, selected detail/summary only when useful');
}

// ---- 8. Independent fan-outs in the same column -------------------------------------------------
{
  const fixture = (owners) => ({
    ...arch,
    nodes: [
      ...[...new Set(owners)].sort().map((i) => n(`s${i}`, `源${i}`, 'gateway')),
      ...owners.map((_, i) => n(`t${i}`, `目标${i}`, 'core')),
    ],
    edges: owners.map((owner, i) => ({ source: `s${owner}`, target: `t${i}`, label: `分支 ${i}` })),
  });
  const check = (board, width, step) => {
    const sc = archScene(width, 18, 's0', board);
    const lines = plain(view(sc, sc.worldWidth, sc.worldHeight, false, 0, 0));
    const sources = sc.cards.filter((c) => c.col === 0);
    const left = sources[0].x + sources[0].width;
    const right = sc.cards.find((c) => c.col === 1).x;
    const trunks = new Map();
    for (const source of sources) {
      const edges = board.edges.filter((e) => e.source === source.id);
      const targets = edges.map((e) => sc.cards.find((c) => c.id === e.target));
      // A non-branch row just inside the farthest elbow identifies this source's vertical leg.
      const far = targets.reduce((a, b) => Math.abs(a.y - source.y) > Math.abs(b.y - source.y) ? a : b);
      const y = far.y + 1 + Math.sign(source.y - far.y);
      const xs = [];
      for (let x = left + 2; x <= right - 4; x++) if (cellAt(lines, x, y) === '│') xs.push(x);
      assert.equal(xs.length, 1, `${source.id}: expected one outer leg on ${lines[y]}`);
      trunks.set(source.id, xs[0]);
      if (width < 110) continue;
      for (const [i, target] of targets.entries()) {
        const row = lines[target.y + 1];
        assert.match(cellAt(lines, xs[0], target.y + 1), /^[╭╰├┼]$/, `branch on ${source.id}'s own trunk`);
        assert.ok(row.includes(`─${edges[i].label}─`), `label clear of trunk and border: ${row}`);
        assert.equal(cellAt(lines, right - 1, target.y + 1), '▶');
      }
    }
    const xs = [...trunks.values()].sort((a, b) => a - b);
    assert.deepEqual(xs, sources.map((_, i) => left + 2 + i * step), `${width}: separate source trunks`);
    if (width >= 110) {
      // Source 1 faces target 5, but they belong to different fans. Their elbows must not join.
      const y = sources.find((c) => c.id === 's1').y + 1;
      assert.equal(cellAt(lines, xs[0] + 1, y), ' ', `unrelated branches joined: ${lines[y]}`);
    }
  };
  const pair = fixture([1, 1, 0, 0, 0, 0]);
  for (const width of [110, 140, 160]) check(pair, width, 2);
  check(pair, 31, 1);
  check(fixture([0, 0, 1, 1, 2, 2]), 31, 1);
  pass('ARCH: interleaved fan-outs keep distinct source trunks and clean branch labels');
}

// ---- V1.6: live drift on cards (docs/CONTRACT.md §11.5) ------------------------------------------
{
  const fresh = {
    'live:projects': { state: 'missing', reason: '源码路径不存在：server/src/projects.ts', resolved_anchors: [] },
    'live:storage': { state: 'stale', reason: '工作区未提交改动', resolved_anchors: [] },
    'live:repo': { state: 'unverified', reason: '未关联源码', resolved_anchors: [] },
    'live:tui': { state: 'missing', reason: '源码路径不存在：cli/src/tui', resolved_anchors: [] },
    'journey:search': { state: 'missing', reason: '源码路径不存在：web/src/GlobalSearch.tsx', resolved_anchors: [] },
    'journey:done': { state: 'stale', reason: '基线 abc1234 之后源码已改动', resolved_anchors: [] },
  };
  const drifted = { ...snapshot, requests: [], live_activity: null, node_freshness: fresh };
  const cols = (l, from, to) => {
    let x = 0, out = '';
    for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(l)) {
      if (x >= from && x < to) out += segment;
      x += displayWidth(segment);
    }
    return out;
  };
  const cardRows = (lines, card) => lines.slice(card.y, card.y + card.height).map((l) => cols(l, card.x, card.x + card.width));
  const W = 160, H = 22;
  const scene = archScene(W, H, 'canvas', arch, drifted);
  const out = view(scene, W, H, false, 0, 0);
  bounded(out, W, H, 'drift arch');
  const lines = plain(out);
  const card = (id) => cardRows(lines, scene.cards.find((c) => c.id === id)).join('\n');
  assert.match(card('projects'), /!缺失/, `missing badge:\n${card('projects')}`);
  assert.match(card('storage'), /△变动/, `stale badge:\n${card('storage')}`);
  for (const id of ['repo', 'tui', 'canvas', 'http-api'])
    assert.doesNotMatch(card(id), /!缺失|△变动/, `${id}: planned / unverified / ok carry no drift badge`);
  // Missing cards get the error tone on their border while unselected; the selection keeps its own.
  const colored = view(scene, W, H, true, 0, 0).lines;
  const pc = scene.cards.find((c) => c.id === 'projects');
  assert.ok(colored[pc.y].includes('\x1b[1;31m╭'), `missing border is red: ${JSON.stringify(colored[pc.y])}`);
  assert.ok(colored.join('').includes('\x1b[1;31m!缺失'), 'missing badge is red');
  assert.ok(colored.join('').includes('\x1b[33m△变动'), 'stale badge is amber');
  const sel = view(archScene(W, H, 'projects', arch, drifted), W, H, true, 0, 0).lines;
  assert.ok(!/\x1b\[1;31m[╭┏]/.test(sel[pc.y]) && sel[pc.y].includes('\x1b[1;96m'), `selected missing card keeps the selection border: ${JSON.stringify(sel[pc.y])}`);
  // Journey cards carry the same badges.
  const js = buildJourneyScene({ snapshot: drifted, board: journey, collapsedIds: new Set(), viewportWidth: W, viewportHeight: 30 });
  const jout = view(js, js.worldWidth, js.worldHeight, false, 0, 0);
  const jl = plain(jout);
  const jcard = (id) => cardRows(jl, js.cards.find((c) => c.id === id)).join('\n');
  assert.match(jcard('search'), /!缺失/, jcard('search'));
  assert.match(jcard('done'), /△变动/, jcard('done'));
  // A demo project never shows drift, whatever the freshness says.
  const demo = view(archScene(W, H, 'canvas', arch, { ...drifted, is_demo: true }), W, H, false, 0, 0);
  assert.ok(!plain(demo).join('').match(/!缺失|△变动/), 'demo has no drift badges');
  for (const word of BANNED) assert.ok(!lines.join('').includes(word) && !jl.join('').includes(word), `banned word ${word}`);
  pass('DRIFT: missing / stale badges, red border for missing, none for planned, unverified or demo');

  // Short, narrow canvases (3-row cards, little width): drift badges have a hard budget, the
  // title and the other badges give way, and drifted cards stay >= 14 wide (the canvas scrolls).
  // Render the whole world so viewport clipping cannot hide a lost badge.
  const topLeft = (rows, card) => cols(rows[card.y], card.x, card.x + 1);
  for (const [w, h] of [[72, 12], [64, 12], [56, 14], [40, 10]]) {
    for (const selId of ['canvas', 'projects', 'storage']) {
      const sc = archScene(w, h, selId, arch, drifted);
      const full = (color) => sc.render({ width: sc.worldWidth, height: sc.worldHeight, scrollX: 0, scrollY: 0, color });
      const rows = plain(full(false));
      const colored = full(true).lines;
      const at = (id) => sc.cards.find((c) => c.id === id);
      const text = (id) => cardRows(rows, at(id)).join('\n');
      const tag = `${w}x${h} sel=${selId}`;
      assert.ok(at('projects').width >= 14 && at('storage').width >= 14, `${tag}: drifted cards keep >= 14 cells`);
      assert.match(text('projects'), /!缺失/, `${tag} missing badge:\n${text('projects')}`);
      assert.match(text('storage'), /△变动/, `${tag} stale badge:\n${text('storage')}`);
      for (const id of ['repo', 'tui', 'canvas', 'http-api'])
        assert.doesNotMatch(text(id), /!缺失|△变动/, `${tag}: ${id} has no drift badge`);
      // Per-card border: selected card bold cyan, unselected missing card red, others plain.
      for (const card of sc.cards) {
        const row = colored[card.y];
        const corner = topLeft(rows, card);
        const isSel = card.id === selId;
        const cell = (() => {
          // The ANSI sequence that paints this card's top-left corner.
          let x = 0;
          let tone = '';
          for (const part of row.split(/(\x1b\[[0-9;]*m)/)) {
            if (part.startsWith('\x1b[')) { tone = part; continue; }
            for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(part)) {
              if (x === card.x) return tone;
              x += displayWidth(segment);
            }
          }
          return '';
        })();
        assert.match(corner, /^[╭┏┌]$/, `${tag}: ${card.id} corner drawn: ${JSON.stringify(rows[card.y])}`);
        if (isSel) assert.equal(cell, '\x1b[1;96m', `${tag}: selected ${card.id} keeps the selection border`);
        else if (card.id === 'projects') assert.equal(cell, '\x1b[1;31m', `${tag}: unselected missing card is red`);
        else assert.notEqual(cell, '\x1b[1;31m', `${tag}: ${card.id} is not red`);
      }
      bounded(view(sc, w, h, true), w, h, `drift ${tag}`);
    }
  }
  pass('DRIFT: 72x12 / 64x12 / 56x14 / 40x10 keep !缺失 and △变动, per-card borders for selected / unselected');
}

console.log(`\n${passed} groups passed`);
