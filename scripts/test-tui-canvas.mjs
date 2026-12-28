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
  for (const mark of ['✓ AI 改完待确认', '! 待办已更新', '◇ 标给 AI 改', '↺ 首页', '◌', '+3']) assert.ok(text.includes(mark), `marker ${mark}`);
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
  assert.ok(plain(view(folded, 140, 18, false, 0, 0)).join('\n').includes('◇ 标给 AI 改 +3'), 'hidden count');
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
      for (const focusedId of [undefined, 'run:run-0', 'phase:2', 'module:1', 'expand_spans'])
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
  for (const id of ['run:run-1', 'run:run-0', 'phase:0', 'phase:1', 'phase:2', 'module:0', 'module:2', 'expand_spans']) assert.ok(ids.includes(id), id);
  assert.equal(scene.focusedId, 'phase:1');
  assert.equal(neighborOf(scene, 'phase:1', 'right'), 'phase:2');
  assert.equal(neighborOf(scene, 'phase:1', 'left'), 'phase:0');
  assert.equal(neighborOf(scene, 'module:0', 'right'), 'module:1');
  assert.ok(neighborOf(scene, 'phase:1', 'up').startsWith('run:'));
  assert.ok(/^(module:|expand_spans)/.test(neighborOf(scene, 'phase:1', 'down')));
  assert.ok(neighborOf(scene, 'module:0', 'up').startsWith('phase:'));
  // Narrow: pills wrap, hits stay inside the pane.
  const narrow = view(workScene(60, 18, { focusedId: 'module:2' }), 60, 18, false, 0, 0);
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

console.log(`\n${passed} groups passed`);
