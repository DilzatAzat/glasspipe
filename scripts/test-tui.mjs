import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  statSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, LiveFeed } from '../cli/dist/cli/tui/client.js';
import { State } from '../cli/dist/cli/tui/state.js';
import { Input } from '../cli/dist/cli/tui/input.js';
import { render } from '../cli/dist/cli/tui/render.js';
import { stripAnsi, displayWidth, truncateWidth, wrapWidth, backspace } from '../cli/dist/cli/tui/width.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../cli/package.json', import.meta.url));
const WS = require('ws');
const { Client: McpClient } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const banned = /锚点|处待核对|定位失效|扫描发现|分支续接|任务包|存为备忘/;
const pass = (label) => console.log('PASS', label);
const press = (s, key) => s.handle(key.length === 1 ? { text: key } : key);
async function until(label, condition) {
  const end = Date.now() + 10000;
  do {
    if (condition()) return;
    await sleep(20);
  } while (Date.now() < end);
  throw Error(`timeout: ${label}`);
}
function bounds(rows, w, h) {
  assert.equal(rows.length, h);
  for (const row of rows) {
    assert(displayWidth(row) <= w, `${displayWidth(row)} > ${w}: ${row}`);
    assert.doesNotMatch(stripAnsi(row), /[\x00-\x1f\x7f-\x9f]/);
  }
}
function frames(state, expected) {
  for (const [w, h] of [
    [140, 18],
    [100, 14],
    [80, 24],
    [56, 20],
    [48, 14],
    [56, 24],
    [128, 36],
    [48, 18],
    [95, 24],
    [96, 24],
  ]) {
    const rows = render(state, w, h, true);
    bounds(rows, w, h);
    if (state.panel) {
      const { box, close } = state.modal;
      assert(
        box.x > 0 &&
          box.y > 0 &&
          Math.abs(2 * box.x + box.width - w) <= 1 &&
          Math.abs(2 * box.y + box.height - h) <= 1,
      );
      const top = stripAnsi(rows[box.y]);
      assert.match(top, /╭─.*\[×\]─╮/);
      assert.equal(displayWidth(top.slice(0, top.indexOf('[×]'))), close.x);
      assert.match(stripAnsi(rows[box.y + box.height - 1]), /╰─+╯/);
    }
    // These fixtures contain neutral project text: check the TUI's own copy, not user content.
    const text = stripAnsi(rows.join('\n'));
    assert.doesNotMatch(text, banned);
    if (expected) assert.match(text, expected);
  }
}

// Project content is evidence: preserve the literals even when UI copy must not use them.
async function originalText(snapshot, api) {
  const terms = banned.source.split('|');
  const content = terms.map((term) => `const msg = "${term}";`);
  const changes = terms.flatMap((term) => [`-旧 ${term}`, `+新 ${term}`]);
  const data = structuredClone(snapshot);
  data.boards.journey.nodes[0].error_cases = terms.map((message) => ({ condition: '原文', message }));
  data.runs[0].spans[0].output_summary = '输出：找不到锚点';
  const state = new State(data, {
    ...api,
    file: async () => ({
      kind: 'file',
      content: [...content, '\t\x1b[31m文本\x1b[0m\u202e'].join('\n'),
      start_line: 1,
    }),
    diff: async () => ({ stats: { additions: 7, deletions: 7 }, diff: changes.join('\n') }),
  });
  const check = async (key, expected) => {
    await press(state, key);
    for (const [w, h, color] of [
      [56, 24, false],
      [128, 36, true],
    ]) {
      const rows = render(state, w, h, color);
      bounds(rows, w, h);
      const lines = rows.map(stripAnsi);
      for (const value of expected)
        assert(
          lines.some((line) => line.includes(value)),
          value,
        );
    }
  };
  await press(state, 'e');
  await check('d', ['输出：找不到锚点']);
  await press(state, '2');
  await check(
    'd',
    terms.map((term) => `原文 · ${term}`),
  );
  await check('v', [...content, '│   文本 ']);
  await check('g', changes);
  pass('verbatim source, both diff sides, error messages and span output; terminal controls removed');
}

async function clientLimits(snapshot) {
  const baseline = { ...snapshot, stream_id: 'repaired', seq: 0 };
  let response = baseline;
  let reads = 0;
  const server = createHttpServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/boards') {
      reads++;
      return res.end(JSON.stringify(response));
    }
    // Valid JSON at exactly 32 MiB and one UTF-8 byte over, without a Content-Length.
    const body = JSON.stringify({ project_id: snapshot.project_id, hits: [], label: '中文' });
    const space = Buffer.alloc(65536, 32);
    let remaining = 32 * 1024 * 1024 + Number(url.searchParams.get('q')) - Buffer.byteLength(body);
    while (remaining >= space.length) {
      res.write(space);
      remaining -= space.length;
    }
    res.write(space.subarray(0, remaining));
    res.end(body);
  });
  const wss = new WS.WebSocketServer({ server });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new Client(server.address().port, snapshot.project_id);
  const seen = [],
    status = [];
  const feed = new LiveFeed(
    client,
    snapshot,
    (s) => seen.push(s),
    (ready) => status.push(ready),
  );
  const broken = (board) => ({ ...baseline.boards, live: board });
  try {
    const connected = once(wss, 'connection');
    feed.start();
    const [ws] = await connected;
    for (const [seq, type, board] of [
      [0, 'snapshot', { edges: [] }],
      [1, 'board_updated', { nodes: [], edges: {} }],
      [2, 'snapshot', null],
    ]) {
      response = { ...baseline, seq };
      ws.send(JSON.stringify({ ...response, type, boards: broken(board) }));
      await until('valid replacement snapshot', () => seen.length === seq + 1);
      assert.deepEqual(seen.at(-1), { ...response, type: 'snapshot' });
      assert.equal(reads, seq + 1);
    }
    ws.send(JSON.stringify({ ...baseline, seq: 3, type: 'requests_updated', requests: [] }));
    await until('next delta on same socket', () => seen.at(-1)?.seq === 3);
    assert.deepEqual(status, [true]);
    assert.equal(reads, 3);
    feed.close();
    response = { ...baseline, boards: broken({ nodes: {}, edges: [] }) };
    await assert.rejects(client.boards(), /快照不完整/);
    pass('malformed first snapshot, board delta and later snapshot repaired by GET; bad HTTP board rejected');
    assert.equal((await client.search('0')).label, '中文');
    await assert.rejects(client.search('1'), /32 MB/);
    pass('chunked HTTP response limit: 32 MiB accepted, one UTF-8 byte over rejected');
  } finally {
    feed.close();
    client.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.closeAllConnections();
    server.close();
  }
}

const mouse = (state, col, row, action = 'click') => state.handle({ kind: 'mouse', col, row, action });
async function clickNode(state, id, repeat = false) {
  if (!repeat && state.row?.node?.id === id) return;
  // Use the actual layout's viewport-relative hit, not a row-list index.
  render(state, 140, 36);
  const hit = state.canvas(140, 33, false).hits.find((h) => h.target.kind === 'node' && h.target.id === id);
  assert(hit, id);
  await mouse(state, hit.x + Math.floor(hit.width / 2), 2 + hit.y + Math.floor(hit.height / 2));
}

// Exercise the full scene interface even when only a single-column engine is
// available. IDs of work cards intentionally do not encode their actions.
class SpatialFixture extends State {
  buildScene(w, h) {
    if (this.view === 'journey') return super.buildScene(w, h);
    const work = this.view === 'work';
    const ids = work ? ['alpha', 'beta', 'gamma', 'delta', 'epsilon'] : ['a', 'b', 'c', 'd'];
    const targets = work
      ? [
          { kind: 'phase', index: 0 },
          { kind: 'phase', index: 1 },
          { kind: 'module', board_id: 'journey', node_id: 'login', index: 0 },
          { kind: 'run', id: 'two' },
          { kind: 'expand_spans' },
        ]
      : ids.map((id) => ({ kind: 'node', id }));
    const cards = ids.map((id, i) => {
      const col = work ? i : i % 2,
        row = work ? 0 : Math.floor(i / 2);
      return {
        id,
        col,
        row,
        x: col * (work ? 12 : 85),
        y: row * 24,
        width: 10,
        height: 3,
        neighbors: {
          left: col ? ids[i - 1] : undefined,
          right: work || !col ? ids[i + 1] : undefined,
          up: row ? ids[i - 2] : undefined,
          down: work ? undefined : ids[i + 2],
        },
      };
    });
    const focusedId = work ? (this.workFocus ?? ids[0]) : this.row.node.id;
    return {
      view: this.view,
      cards,
      worldWidth: 110,
      worldHeight: 40,
      focusedId,
      render({ width, height, scrollX, scrollY }) {
        assert.equal(width, w);
        assert.equal(height, h);
        const lines = Array.from({ length: height }, () => '界'.repeat(Math.floor(width / 2)));
        const hits = cards.map((c, i) => ({
          x: c.x - scrollX,
          y: c.y - scrollY,
          width: c.width,
          height: c.height,
          target: targets[i],
        }));
        return {
          lines,
          hits,
          scrollX,
          scrollY,
          canScroll: {
            left: scrollX > 0,
            right: scrollX + width < 110,
            up: scrollY > 0,
            down: scrollY + height < 40,
          },
        };
      },
    };
  }
}
async function interactions(snapshot, api) {
  const data = structuredClone(snapshot);
  data.boards.live.nodes.push({ id: 'c', title: '缓存' }, { id: 'd', title: '结果' });
  data.runs.push({ ...data.runs[0], id: 'two', title: '第二次运行', macro_summary: '第二次结论', spans: [] });
  const state = new SpatialFixture(data, api, 'arch');
  const draw = () => render(state, 56, 20);
  for (const [w, h] of [
    [140, 18],
    [100, 14],
    [80, 24],
    [56, 20],
    [48, 14],
  ]) {
    const frame = render(state, w, h, true);
    bounds(frame, w, h);
    for (const body of frame.slice(2, -1)) assert.equal(stripAnsi(body), '界'.repeat(w / 2));
    assert.match(stripAnsi(frame[0]), /▸\[3 系统架构\]/);
    assert.match(stripAnsi(frame.at(-1)), /入口.*q 退出/);
    await press(state, '?');
    frames(state, /快捷键/);
    await press(state, 'esc');
  }
  draw();
  for (const [k, id] of [
    ['right', 'b'],
    ['down', 'd'],
    ['left', 'c'],
    ['up', 'a'],
    ['l', 'b'],
    ['j', 'd'],
    ['h', 'c'],
    ['k', 'a'],
  ]) {
    await press(state, k);
    const frame = draw();
    assert.equal(state.row.node.id, id);
    assert.equal(state.scrollX > 0, ['b', 'd'].includes(id));
    assert.equal(state.scrollY > 0, ['c', 'd'].includes(id));
    assert(frame[1].includes(state.scrollY ? '▴' : '▾'));
  }
  for (const k of ['L', 'J']) await press(state, k);
  draw();
  assert(state.scrollX > 0 && state.scrollY > 0);
  for (const k of ['H', 'K']) await press(state, k);
  draw();
  assert.equal(state.scrollX + state.scrollY, 0);
  await mouse(state, 5, 4, 'wheelDown');
  draw();
  assert(state.scrollY > 0);
  await mouse(state, 5, 4, 'wheelUp');
  draw();
  assert.equal(state.scrollY, 0);
  await mouse(state, 5, 4, 'wheelRight');
  draw();
  assert.equal(state.scrollX, 3);
  assert.equal(state.scrollY, 0);
  await mouse(state, 5, 4, 'wheelLeft');
  assert.equal(state.scrollX, 0);
  render(state, 56, 50);
  await mouse(state, 5, 4, 'wheelDown');
  render(state, 56, 50);
  assert.equal(state.scrollX, 3);
  await mouse(state, 5, 4, 'wheelUp');
  assert.equal(state.scrollX, 0);
  // Resize first (resumes following), then click the visible sliver of b.
  draw();
  for (let i = 0; i < 8; i++) await press(state, 'L');
  draw();
  await mouse(state, 54, 3);
  draw();
  assert.equal(state.row.node.id, 'b');
  assert(state.scrollX + 56 >= 95);
  pass('full-width layout A, CJK modal margins, spatial arrows/hjkl, camera tracking, pan and wheel');

  const tab = async (label) => {
    const header = render(state, 140, 18)[0];
    const i = header.indexOf(label);
    assert(i >= 0);
    await mouse(state, displayWidth(header.slice(0, i)) + 2, 0);
  };
  await tab('用户全流程');
  assert.equal(state.view, 'journey');
  await clickNode(state, 'home');
  assert.equal(state.row.node.id, 'home');
  assert(!state.panel);
  await clickNode(state, 'home', true);
  assert.equal(state.panel.kind, 'detail');
  draw();
  await mouse(state, 0, 0);
  assert(!state.panel);
  await clickNode(state, 'login');
  await clickNode(state, 'login', true);
  assert.equal(state.board.board_id, 'form');
  assert.match(draw()[1], /← 使用流程 › 提交表单/);
  await mouse(state, 0, 1);
  assert.equal(state.board.board_id, 'journey');
  await press(state, 'enter');
  draw();
  await press(state, 'left');
  assert.equal(state.board.board_id, 'journey');
  await press(state, 'd');
  render(state, 48, 14);
  await mouse(state, 16, 6, 'wheelDown');
  assert(state.scroll > 0);
  await mouse(state, 16, 6, 'wheelUp');
  assert.equal(state.scroll, 0);
  await mouse(state, 16, 6);
  assert(state.panel);
  const close = state.modal.close;
  await mouse(state, close.x + 1, close.y);
  assert(!state.panel);
  for (const key of ['r', '/']) {
    await press(state, key);
    draw();
    await mouse(state, 0, 0);
    assert(!state.panel);
  }
  const documents = new State(
    data,
    {
      ...api,
      file: async () => ({
        kind: 'file',
        content: ['长行'.repeat(120), '焦点', ...Array(25).fill('正文')].join('\n'),
        start_line: 40,
        focus_line: 41,
      }),
      diff: async () => ({
        stats: { additions: 25, deletions: 0 },
        diff: Array(25).fill('+正文').join('\n'),
      }),
    },
    'journey',
  );
  for (const key of ['v', 'g']) {
    await press(documents, key);
    const text = render(documents, 48, 14).join('\n');
    if (key === 'v') assert.match(text, />\s*41 │ 焦点/);
    const start = documents.scroll;
    await mouse(documents, 5, 4, 'wheelDown');
    render(documents, 48, 14);
    assert(documents.scroll > start);
    await mouse(documents, 5, 4, 'wheelUp');
    assert.equal(documents.scroll, start);
    await press(documents, 'esc');
  }
  pass(
    'clickable tabs, card selection/repeat, drill/back, detail/source/diff wheel, inside/outside and close button',
  );

  await tab('工作白盒');
  assert.equal(state.view, 'work');
  const work = () => render(state, 100, 14);
  work();
  await mouse(state, 13, 3);
  assert.equal(state.selectedPhaseIndex, 1);
  await press(state, 'enter');
  assert.equal(state.panel.kind, 'detail');
  await press(state, 'esc');
  work();
  await mouse(state, 49, 3);
  assert(state.spansExpanded);
  work();
  await mouse(state, 37, 3);
  assert.equal(state.row.run.id, 'two');
  assert(!state.spansExpanded);
  work();
  await mouse(state, 25, 3);
  assert.equal(state.view, 'journey');
  assert.equal(state.row.node.id, 'login');
  await tab('工作白盒');
  work();
  await press(state, 'right');
  await press(state, 'right');
  await press(state, 'enter');
  assert.equal(state.view, 'journey');
  assert.equal(state.row.node.id, 'login');
  await tab('工作白盒');
  work();
  for (let i = 0; i < 3; i++) await press(state, 'right');
  assert.equal(state.row.run.id, 'one');
  const preview = work();
  assert.match(preview[1], /登录体验/);
  assert.match(preview.at(-1), /Enter 切换到 Codex · 第二次运行/);
  await press(state, 'e');
  await press(state, 'd');
  const detail = render(state, 140, 24).join('\n');
  assert.match(detail, /正在改善登录流程/);
  assert.match(detail, /raw-command/);
  assert.doesNotMatch(detail, /第二次结论/);
  await press(state, 'esc');
  state.update(structuredClone(data));
  assert.match(work().at(-1), /Enter 切换到 Codex · 第二次运行/);
  assert.equal(state.row.run.id, 'one');
  assert(state.spansExpanded, 'WS update must not activate a highlighted run');
  await press(state, 'enter');
  assert.equal(state.row.run.id, 'two');
  assert(!state.spansExpanded);
  await tab('系统架构');
  assert.equal(state.view, 'arch');
  pass('work phase, raw spans, run selection, mouse and spatial Enter jump to a module');
}

// Standalone shell builds have a phase-only stub. Model stable opaque identities,
// changing screen positions and clipped hits; also exercise the real layout after merge.
class ReflowFixture extends State {
  buildScene(w, h) {
    if (this.view !== 'work') return super.buildScene(w, h);
    const run = this.data.runs[0];
    const phases = run.phases.map((_, index) => ({ kind: 'phase', index }));
    const modules = run.touched_modules.map(({ board_id, node_id }, index) => ({
      kind: 'module',
      board_id,
      node_id,
      index,
    }));
    const targets = [...phases, ...modules];
    const ids = targets.map((t) =>
      t.kind === 'phase' ? `step-${t.index}` : JSON.stringify([t.node_id, t.board_id]),
    );
    const cards = targets.map((t, i) => ({
      id: ids[i],
      x: t.index * 24,
      y: t.kind === 'phase' ? 0 : 5 + (this.data.runs.length - 1) * 15,
      width: 20,
      height: 3,
      col: t.index,
      row: t.kind === 'phase' ? 0 : 1,
      neighbors: { left: ids[i - 1], right: ids[i + 1], down: ids[phases.length], up: ids[0] },
    }));
    const focusedId = ids.includes(this.workFocus) ? this.workFocus : ids[this.selectedPhaseIndex];
    return {
      view: 'work',
      cards,
      focusedId,
      worldWidth: Math.max(w, 72),
      worldHeight: 48,
      render({ scrollX, scrollY }) {
        const hits = cards.flatMap((c, i) => {
          const x = Math.max(0, c.x - scrollX),
            y = Math.max(0, c.y - scrollY);
          const width = Math.min(w, c.x + c.width - scrollX) - x;
          const height = Math.min(h, c.y + c.height - scrollY) - y;
          return width > 0 && height > 0 ? [{ x, y, width, height, target: targets[i] }] : [];
        });
        return {
          lines: Array(h).fill(''),
          hits,
          scrollX,
          scrollY,
          canScroll: { up: scrollY > 0, down: scrollY + h < 48, left: scrollX > 0, right: scrollX + w < 72 },
        };
      },
    };
  }
}

async function liveFocus(snapshot, api) {
  const data = structuredClone(snapshot);
  const run = data.runs[0];
  run.touched_modules.push({ board_id: 'journey', node_id: 'home', title: '打开首页', span_count: 1 });
  data.requests.push({ ...data.requests[0], id: 'second', node_id: 'home' });
  const reordered = structuredClone(data);
  reordered.runs[0].touched_modules[1].span_count = 5;
  reordered.runs[0].touched_modules.reverse();
  const writes = [];
  const fake = {
    ...api,
    updateRequest: async (m, status) => writes.push([m.id, m.board_id, m.node_id, status]),
    createRequest: async (d) => writes.push([d.board_id, d.node_id, d.instruction]),
  };
  const engines = [ReflowFixture];
  if (existsSync(join(root, 'cli/src/tui/canvas.ts'))) engines.push(State);
  for (const Engine of engines) {
    const s = new Engine(data, fake);
    s.connected = true;
    const draw = () => render(s, 140, 18, true).map(stripAnsi);
    draw();
    await press(s, 'down');
    draw();
    assert.equal(s.row.node.id, 'login');
    const focus = s.workFocus;
    s.update(reordered);
    assert.match(draw().at(-1), /用户登录/);
    assert.equal(s.scene.focusedId, focus);
    assert.equal(s.workFocus, focus);
    const card = s.scene.cards.find((c) => c.id === focus);
    const hit = s.viewport.hits.find((h) => h.x === card.x - s.scrollX && h.y === card.y - s.scrollY);
    assert.deepEqual(hit.target, { kind: 'module', board_id: 'journey', node_id: 'login', index: 1 });
    assert.deepEqual(s.workTarget, hit.target);
    assert.equal(s.row.board.board_id, 'journey');
    assert.equal(s.row.node.id, 'login');
    await press(s, 'a');
    assert.deepEqual(writes.pop(), ['req', 'journey', 'login', 'done']);
    await press(s, 'r');
    assert.equal(s.panel.target.node.id, 'login');
    await s.handle({ text: '核对身份' });
    s.update(data); // Submit before the scheduled redraw.
    await press(s, 'enter');
    assert.deepEqual(writes.pop(), ['journey', 'login', '核对身份']);
    s.update(reordered);
    await press(s, 'enter');
    assert.equal(s.view, 'journey');
    assert.equal(s.row.node.id, 'login');
    pass(
      `${Engine.name}: two reviews, reordered modules keep focus, footer, approval, draft and Enter aligned`,
    );
  }

  const s = new ReflowFixture(data, fake);
  s.connected = true;
  const draw = () => render(s, 56, 14);
  draw();
  await mouse(s, 50, 2); // third phase, partially clipped at the right edge
  draw();
  assert.equal(s.selectedPhaseIndex, 2);
  assert(s.scrollX + 56 >= 68);
  const small = structuredClone(data);
  small.runs[0].phases.pop();
  s.update(small);
  draw();
  assert.equal(s.selectedPhaseIndex, 1);
  assert.deepEqual(s.workTarget, { kind: 'phase', index: 1 });
  assert.equal(s.workFocus, s.scene.focusedId);
  await press(s, 'down');
  const shifted = structuredClone(data);
  shifted.runs.push({ ...run, id: 'extra' });
  s.update(shifted);
  draw();
  assert(s.scrollY > 0 && s.workTarget.node_id === 'login');
  await mouse(s, 1, 3, 'wheelDown');
  draw();
  const manual = s.scrollY;
  s.update(data);
  draw();
  assert.equal(s.scrollY, manual);
  assert.equal(s.workTarget, undefined);
  await press(s, 'a');
  assert.match(s.notice, /重新选择/);
  render(s, 60, 14);
  assert.equal(s.workTarget.node_id, 'login');
  await press(s, 'g');
  const missingReview = structuredClone(data);
  missingReview.requests.shift();
  s.update(missingReview);
  await press(s, 'x');
  assert.match(s.notice, /重新选择/);
  assert(!s.panel);
  s.update(data);
  draw();
  // Even with valid reviews on both modules, a stale action must never use a different row.
  for (const key of ['a', 'x', 'r']) {
    s.index = s.rows.findIndex((row) => row.node?.id === 'home');
    await press(s, key);
    assert.match(s.notice, /重新选择/);
    assert(!s.panel);
    draw();
  }
  await press(s, 'r');
  await s.handle({ text: '不要发给其他模块' });
  const missingNode = structuredClone(data);
  missingNode.boards.journey.nodes.shift();
  s.update(missingNode);
  await press(s, 'enter');
  assert.match(s.notice, /重新选择/);
  assert(!s.panel);
  const missingModule = structuredClone(data);
  missingModule.runs[0].touched_modules.shift();
  s.update(missingModule);
  draw();
  assert.equal(s.workTarget.kind, 'phase');
  await press(s, 'r');
  assert(!s.panel);
  assert.deepEqual(writes, []);
  pass(
    'clipped phase click, phase fallback, live reflow vs manual camera, hidden/removed target and stale diff',
  );
}

// V1.6 (docs/CONTRACT.md §11.5): drift summary in the context strip, exact reason in the detail.
async function driftViews(snapshot, api) {
  const data = structuredClone(snapshot);
  data.node_freshness = {
    'live:a': { state: 'missing', reason: '源码路径不存在：web/src/Entry.tsx', resolved_anchors: [] },
    'live:b': { state: 'stale', reason: '基线 abc1234 之后源码已改动', resolved_anchors: [] },
    'journey:login': { state: 'stale', reason: '工作区未提交改动', resolved_anchors: [] },
    'journey:home': { state: 'planned', reason: '规划中 · 尚未绑定源码', resolved_anchors: [] },
    'form:save': { state: 'unverified', reason: '未关联源码', resolved_anchors: [] },
  };
  const s = new State(data, api, 'arch');
  s.connected = true;
  const strip = (w) => stripAnsi(render(s, w, 20)[1]);
  assert.match(strip(140), /⚠ 1 源码缺失 · 2 源码已变/, strip(140));
  assert.match(strip(56), /⚠ 1 源码缺失 · 2 源码已变/, strip(56));
  // The summary outranks the descriptive text: at 40 the full form still fits, at 30 the compact one.
  assert.match(strip(40), /⚠ 1 源码缺失 · 2 源码已变/, strip(40));
  assert.match(strip(30), /⚠ 缺1 变2/, strip(30));
  for (const w of [140, 56, 48, 40]) assert.match(strip(w), / ⚠/, `summary keeps a space before it at ${w}`);
  for (const w of [140, 100, 80, 56, 48, 30]) bounds(render(s, w, 20, true), w, 20);
  // The summary is red while anything is missing.
  assert(render(s, 140, 20, true)[1].includes('\x1b[31m ⚠ 1 源码缺失'));
  // Detail of the missing card: the exact reason and how to sync, before everything else.
  await press(s, 'd');
  let text = render(s, 120, 30).map(stripAnsi).join('\n');
  assert.match(text, /! 源码缺失 · 源码路径不存在：web\/src\/Entry\.tsx/, text);
  assert.match(text, /用 Glasspipe check_drift 并把看板同步到最新源码/);
  // The drift line comes right after the title (wrapped title lines included).
  const body = text.split('\n').slice(text.split('\n').findIndex((l) => l.includes('╭─ 详情')) + 1);
  assert.match(body[0], /│ 入口 /, text);
  assert.match(body[1], /│ ! 源码缺失 · /, text);
  assert.match(body[2], /│ 同步：/, text);
  await press(s, 'esc');
  await press(s, 'right');
  assert.equal(s.row?.node?.id, 'b');
  await press(s, 'd');
  text = render(s, 120, 30).map(stripAnsi).join('\n');
  assert.match(text, /△ 源码已变 · 基线 abc1234 之后源码已改动/, text);
  frames(s, /源码已变/);
  await press(s, 'esc');
  // Footer summary names the drift of the selected card too.
  assert.match(stripAnsi(render(s, 140, 20).at(-1)), /源码已变/);
  // All four views carry the summary, longest form that fits, compact before it disappears.
  // The descriptive text is cut first; displayWidth stays within cols at every width.
  for (const v of ['work', 'journey', 'arch', 'git']) {
    const vs = new State(structuredClone(data), api, v);
    vs.connected = true;
    const line = (w) => stripAnsi(render(vs, w, 20)[1]);
    assert.match(line(140), /⚠ 1 源码缺失 · 2 源码已变/, `${v} @140: ${line(140)}`);
    if (v !== 'git') {
      for (const w of [56, 40, 30, 28, 26, 24, 20, 16, 12, 10])
        assert.match(line(w), /⚠( 1 源码缺失 · 2 源码已变| 缺1 变2|3)/, `${v} @${w}: ${JSON.stringify(line(w))}`);
      assert.match(line(28), /⚠ 缺1 变2/, `${v} @28 keeps the compact counts: ${line(28)}`);
    } else {
      // Git keeps its sub-tabs ([变更] [分支] [日志], 20 cells); the summary follows them.
      for (const w of [80, 56, 40, 30, 26, 24, 16, 10]) assert.match(line(w), /⚠( 1 源码缺失 · 2 源码已变| 缺1 变2|3)/, `git @${w}: ${JSON.stringify(line(w))}`);
      assert.match(line(56), /^\[变更\] \[分支\] \[日志\].*⚠ 1 源码缺失 · 2 源码已变$/, `git @56: ${line(56)}`);
      assert.match(line(30), /^\[变更\] \[分支\] \[日志\].*⚠ 缺1 变2$/, `git @30: ${line(30)}`);
      assert.match(line(24), /^\[变更\] \[分支\] \[日志\].*⚠3$/, `git @24 falls back to the total: ${line(24)}`);
    }
    for (let w = 1; w <= 160; w++) {
      for (const color of [false, true]) {
        const out = render(vs, w, 20, color);
        for (const row of out) assert(displayWidth(stripAnsi(row)) <= w, `${v} @${w} color=${color}: ${JSON.stringify(stripAnsi(row))}`);
      }
    }
  }
  // Clean projects and the demo show nothing.
  const clean = new State({ ...structuredClone(snapshot), node_freshness: {} }, api, 'arch');
  assert.doesNotMatch(stripAnsi(render(clean, 140, 20)[1]), /⚠/);
  const demo = new State({ ...data, is_demo: true }, api, 'arch');
  assert.doesNotMatch(render(demo, 140, 20).map(stripAnsi).join('\n'), /⚠|源码缺失|源码已变|!缺失|△变动/);
  await press(demo, 'd');
  assert.doesNotMatch(render(demo, 120, 30).map(stripAnsi).join('\n'), /源码缺失|check_drift/);
  pass('drift: context summary, red tone, exact reason and sync hint in detail, nothing on clean or demo');
}

async function panelsAndTree(snapshot, api) {
  const data = structuredClone(snapshot);
  data.boards.live.nodes[0].child_board_id = 'form';
  data.boards.form.dimension = 'architecture';
  data.boards.form.view_mode = 'tree';
  data.boards.form.nodes.push({ id: 'next', title: '下一步' });
  data.boards.form.edges.push({ source: 'save', target: 'next' });
  const sent = [];
  const s = new State(data, { ...api, createRequest: async (d) => sent.push(d) }, 'arch');
  s.connected = true;
  await press(s, 'enter');
  const draw = () => render(s, 100, 20);
  draw();
  assert.equal(s.view, 'arch');
  assert.equal(s.scene.view, 'journey');
  await press(s, 'z');
  assert(s.collapsedIds.has('save'));
  await press(s, 'esc');
  await press(s, '?');
  assert.match(draw().join('\n'), /按住 Shift \/ Option 拖动可选择文字/);
  await press(s, 'esc');
  for (const key of ['r', '/']) {
    await press(s, key);
    await s.handle({ text: '保留草稿' });
    const tiny = render(s, 56, 4);
    assert.match(tiny.at(-1), /窗口太小，按 Esc 关闭/);
    assert(!s.editing && !s.modal);
    await s.handle({ text: '不能输入' });
    await press(s, 'enter');
    bounds(render(s, 8, 10), 8, 10);
    await press(s, 'backspace');
    assert.equal(s.panel.text, '保留草稿');
    assert.deepEqual(sent, []);
    if (key === '/') await press(s, 'esc');
    else {
      draw();
      await mouse(s, 0, 0);
    }
    assert(!s.panel);
    draw();
  }
  await clickNode(s, 'b');
  await press(s, 'r');
  assert.equal(s.panel.text, '');
  await press(s, 'esc');
  await clickNode(s, 'a');
  await press(s, 'r');
  assert.equal(s.panel.text, '保留草稿');
  await press(s, 'enter');
  assert.equal(sent[0].instruction, '保留草稿');
  await press(s, 'r');
  assert.equal(s.panel.text, '');
  await press(s, 'esc');
  await press(s, '2');
  await press(s, 'r');
  await press(s, 'tab');
  await s.handle({ text: '范围草稿' });
  draw();
  await mouse(s, 0, 0);
  await press(s, 'r');
  assert.equal(s.panel.text, '范围草稿');
  assert.equal(s.panel.scope, 1);
  pass(
    'architecture tree drill, help, tiny modal guard, per-target drafts restored on reopen and cleared on success',
  );
}

// Layout A shell bars: what the context bar and footer say for each view and card kind.
async function shellPolish(snapshot, api) {
  const plain = (state, w = 140, h = 18) => {
    const rows = render(state, w, h, true);
    bounds(rows, w, h);
    return rows.map(stripAnsi);
  };
  const data = structuredClone(snapshot);
  data.runs[0].phases[0].detail = '细读表单校验';
  data.boards.journey.nodes.push(
    { id: 'gone', title: '外部子流程', child_board_id: 'missing' },
    { id: 'self', title: '自身入口', child_board_id: 'journey' },
  );

  // P0: a drillable card reads as a sub-flow, never as an orphan separator.
  const journey = new State(data, api, 'journey');
  journey.connected = true;
  let rows = plain(journey);
  assert.equal(journey.row.node.id, 'login');
  assert.doesNotMatch(rows.at(-1), / · › · |· ›$/);
  assert.match(rows.at(-1), /用户登录 · .*子流程 \+1/);
  assert.match(rows.at(-1), /Enter 下钻/);
  assert.doesNotMatch(rows.at(-1), /Enter 详情/);
  journey.index = journey.rows.findIndex((r) => r.node?.id === 'home');
  rows = plain(journey);
  assert.match(rows.at(-1), /Enter 详情/);
  assert.doesNotMatch(rows.at(-1), /Enter 下钻/);
  for (const w of [140, 100, 80, 56]) assert.doesNotMatch(plain(journey, w).join('\n'), / › · /);
  pass('drillable cards show 子流程 +N, footer Enter hint follows drill vs detail');

  // Each footer hint is checked against what the key then does.
  const select = (state, id) => {
    state.index = state.rows.findIndex((r) => r.node?.id === id);
    assert(state.index >= 0, id);
    return plain(state);
  };
  const { badges } = await import('../cli/dist/cli/tui/model.js');
  const loop = structuredClone(data);
  // journey › form › nested, where nested links back to its ancestor journey board.
  loop.boards.form.nodes[0].child_board_id = 'nested';
  loop.boards.nested = {
    board_id: 'nested',
    title: '嵌套步骤',
    dimension: 'journey',
    nodes: [{ id: 'up', title: '回到流程', child_board_id: 'journey' }],
    edges: [],
  };
  const flow = new State(loop, api, 'journey');
  // A child board that is not loaded: no drill badge, Enter opens the detail.
  assert.equal(badges(flow.data, flow.data.boards.journey, flow.data.boards.journey.nodes.find((n) => n.id === 'gone')), '');
  rows = select(flow, 'gone');
  assert.match(rows.at(-1), /^外部子流程 +←↑↓→ 选卡片 {2}Enter 详情 {2}v 源码/);
  assert.doesNotMatch(rows.join('\n'), /可下钻|子流程 \+|Enter 下钻/);
  await press(flow, 'enter');
  assert.equal(flow.panel?.kind, 'detail');
  assert.equal(flow.board.board_id, 'journey');
  await press(flow, 'esc');
  // Self-reference: Enter is refused, so the hint points at d.
  rows = select(flow, 'self');
  assert.match(rows.at(-1), /←↑↓→ 选卡片 {2}d 详情 {2}v 源码/);
  assert.doesNotMatch(rows.at(-1), /Enter/);
  await press(flow, 'enter');
  assert.equal(flow.panel, undefined);
  assert.equal(flow.board.board_id, 'journey');
  await press(flow, 'd');
  assert.equal(flow.panel?.kind, 'detail');
  await press(flow, 'esc');
  // Normal drill, then a card that links back to an ancestor.
  rows = select(flow, 'login');
  assert.match(rows.at(-1), /←↑↓→ 选卡片 {2}Enter 下钻 {2}v 源码/);
  await press(flow, 'enter');
  assert.equal(flow.board.board_id, 'form');
  rows = select(flow, 'save');
  assert.match(rows.at(-1), /Enter 下钻/);
  await press(flow, 'enter');
  assert.equal(flow.board.board_id, 'nested');
  assert.equal(flow.stack.length, 3);
  rows = select(flow, 'up');
  assert.match(rows.at(-1), /^回到流程 · 子流程 \+\d+ +←↑↓→ 选卡片 {2}d 详情 {2}v 源码/);
  await press(flow, 'enter');
  assert.equal(flow.panel, undefined);
  assert.equal(flow.board.board_id, 'nested');
  assert.equal(flow.stack.length, 3);
  for (const w of [100, 80]) assert.match(plain(flow, w).at(-1), /d 详情/);
  pass('missing child: no badge + Enter 详情; self or ancestor child: d 详情, Enter refused; normal drill');

  // P1: arch without explicit layers lists no default group; explicit layers still show.
  const flat = structuredClone(snapshot);
  flat.boards.live = {
    board_id: 'live',
    title: 'AuditBot',
    nodes: ['采集', '解析', '比对', '报告', '通知', '归档'].map((title, i) => ({ id: `m${i}`, title })),
    edges: [],
  };
  const arch = new State(flat, api, 'arch');
  rows = plain(arch);
  assert.match(rows[1], /AuditBot {2}· {2}6 模块/);
  assert.doesNotMatch(rows[1], /· {2}模块/);
  assert.match(rows.at(-1), /Enter 详情/);
  rows = plain(new State(snapshot, api, 'arch'));
  assert.match(rows[1], /服务架构 {2}· {2}2 模块 {2}· {2}客户端 → 服务端/);
  pass('arch context bar lists layers only when nodes declare them');

  // P1: the work bar carries run identity; the canvas alone draws the phase track.
  const work = new State(data, api, 'work');
  for (const w of [140, 100, 80]) {
    rows = plain(work, w);
    assert.doesNotMatch(rows[1], /①|→ ②/);
  }
  rows = plain(work, 140);
  assert.match(rows[1], /Codex {2}· {2}登录体验 {2}· {2}3 阶段 {2}· {2}涉及模块 1 {2}· {2}e 展开明细/);
  assert.match(rows.join('\n'), /①/);
  assert.equal(work.row.run.id, 'one');
  assert.equal(work.row.node, undefined);
  assert.match(rows.at(-1), /←↑↓→ 选阶段\/模块 {2}d 详情 {2}e 明细 {2}\/ 搜索 {2}\? 帮助 {2}q 退出$/);
  await press(work, 'e');
  assert.match(plain(work, 140)[1], /e 收起明细/);
  await press(work, 'e');
  await press(work, 'd');
  frames(work, /细读表单校验/);
  await press(work, 'esc');
  await press(work, 'down');
  plain(work, 140);
  assert.equal(work.row.node?.id, 'login');
  rows = plain(work, 140);
  assert.match(rows.at(-1), /Enter 跳到地图 {2}v 源码 {2}g 差异 {2}r 提要求 {2}\? 帮助 {2}q 退出/);
  const demo = new State({ ...structuredClone(data), is_demo: true }, api, 'work');
  plain(demo, 140);
  await press(demo, 'down');
  assert.equal(demo.row.node?.id, 'login');
  rows = plain(demo, 140);
  assert.match(rows.at(-1), /Enter 跳到地图 {2}v 源码 {2}g 差异 {2}\? 帮助/);
  assert.doesNotMatch(rows.at(-1), /r 提要求/);
  pass('work context shows harness, phase and module counts; footer hints follow phase vs module');

  // On the run row, Enter differs by focus (phase: detail, step toggle: expand, current run: no-op).
  // The footer advertises only d and e, which behave the same on all of them.
  const single = structuredClone(data);
  single.runs = [{ ...single.runs[0], phases: single.runs[0].phases.slice(0, 1), touched_modules: [] }];
  const solo = new State(single, api, 'work');
  const hint = /←↑↓→ 选阶段\/模块 {2}d 详情 {2}e 明细 {2}\/ 搜索 {2}\? 帮助 {2}q 退出$/;
  const footerAt = (w) => plain(solo, w).at(-1);
  const focusCheck = async (kind) => {
    assert.equal(solo.workTarget?.kind, kind);
    assert.equal(solo.row.node, undefined);
    assert.match(footerAt(140), hint);
    assert.match(footerAt(100), /←↑↓→ 选阶段\/模块 {2}d 详情 {2}e 明细 {2}\? 帮助/);
    assert.match(footerAt(80), /d 详情 {2}e 明细 {2}\? 帮助/);
    for (const w of [140, 100, 80, 56]) assert.doesNotMatch(footerAt(w), /Enter/);
    await press(solo, 'd');
    assert.equal(solo.panel?.kind, 'detail');
    await press(solo, 'esc');
    const before = solo.spansExpanded;
    await press(solo, 'e');
    assert.equal(solo.spansExpanded, !before);
    await press(solo, 'e');
    footerAt(140);
  };
  footerAt(140);
  await focusCheck('phase');
  await press(solo, 'down');
  footerAt(140);
  await focusCheck('expand_spans');
  await press(solo, 'enter');
  assert(solo.spansExpanded && !solo.panel, 'Enter on the toggle expands, never opens a detail');
  await press(solo, 'enter');
  footerAt(140);
  await press(solo, 'up');
  footerAt(140);
  await press(solo, 'up');
  footerAt(140);
  await focusCheck('run');
  await press(solo, 'enter');
  assert(!solo.panel && !solo.spansExpanded, 'Enter on the current run pill does nothing');
  const bare = new State({ ...structuredClone(single), runs: [{ ...single.runs[0], phases: [] }] }, api, 'work');
  assert.match(plain(bare, 140).at(-1), hint);
  assert.equal(bare.workTarget?.kind, 'run');
  // Previewing another run keeps its Enter hint; it is not a run-row hint.
  const two = structuredClone(data);
  two.runs.push({ ...two.runs[0], id: 'two', title: '第二次运行', status: 'ok', updated_at: '2025' });
  const multi = new State(two, api, 'work');
  plain(multi, 140);
  await press(multi, 'up');
  await press(multi, 'right');
  assert.equal(multi.previewRun?.id, 'two');
  assert.match(plain(multi, 140).at(-1), /^Enter 切换到 Codex · 第二次运行/);
  pass('work run row hints d 详情 / e 明细 on phase, step toggle and current run; preview keeps Enter 切换到');

  // P1: overflow is labelled and highlighted in Layout A, compact on narrow panes.
  const wide = new SpatialFixture(structuredClone(snapshot), api, 'arch');
  for (const [w, h] of [
    [140, 18],
    [80, 18],
    [72, 18],
  ]) {
    const colored = render(wide, w, h, true);
    bounds(colored, w, h);
    const bar = stripAnsi(colored[1]);
    assert.match(bar, /\[滚动 [◂▸▴▾]+\]$/);
    assert.equal(displayWidth(bar), w);
    assert(colored[1].includes(`\x1b[${'33'}m[滚动`));
  }
  for (const w of [71, 56, 48]) {
    const bar = stripAnsi(render(wide, w, 18, true)[1]);
    assert.doesNotMatch(bar, /滚动/);
    assert.match(bar, /[▸▾]$/);
    assert(displayWidth(bar) <= w);
  }
  assert.doesNotMatch(plain(new State(snapshot, api, 'arch'), 140)[1], /滚动/);
  // Drilled: the back button keeps its cell even with the scroll label on the same row.
  const drill = new State(structuredClone(snapshot), api, 'journey');
  plain(drill);
  await press(drill, 'enter');
  assert.equal(drill.board.board_id, 'form');
  rows = plain(drill);
  assert.deepEqual(drill.backButton, { x: 0, y: 1, width: 2, height: 1 });
  assert(rows[1].startsWith('← 使用流程 › 提交表单'));
  pass('scroll overflow reads [滚动 ◂▸▴▾] in gold at >=72 cols, bare arrows below, back button intact');
}

async function units() {
  const source = join(root, 'cli/src/tui');
  for (const f of readdirSync(source)) assert.doesNotMatch(readFileSync(join(source, f), 'utf8'), banned);
  for (const [text, n] of [
    ['终端Ａ', 6],
    ['e\u0301', 1],
    ['\u0301', 0],
    ['👩🏽‍💻', 2],
    ['🇺🇦', 2],
    ['🧑‍🧑‍🧒', 2],
    ['1️⃣', 2],
    ['☀️', 2],
    ['\x1b[31m红\x1b[0m', 2],
    ['\x1b[?25l', 0],
  ])
    assert.equal(displayWidth(text), n, text);
  assert.equal(stripAnsi('\x1b[32mxyz\x1b[0m'), 'xyz');
  assert.equal(truncateWidth('中文测试', 5), '中文…');
  assert.equal(truncateWidth('A👩🏽‍💻文', 4), 'A👩🏽‍💻…');
  assert.deepEqual(wrapWidth('试试e\u0301🙂\n123', 4), ['试试', 'e\u0301🙂', '123']);
  assert.equal(backspace('输入👩🏽‍💻'), '输入');
  for (let n = 1; n < 40; n++)
    for (const row of wrapWidth('🙂Ａbc👨‍👩‍👦'.repeat(12), n)) assert(displayWidth(row) <= n);
  const keys = [];
  const input = new Input((k) => keys.push(k));
  for (const byte of Buffer.from('中文\x1b[A\x1b[B\x1bOC\x1b[D\t\r\x7f\x03\x1b'))
    input.push(Buffer.from([byte]));
  await sleep(65);
  input.push(Buffer.from('\x1b[200~两行\nq\x1b[201~'));
  input.dispose();
  assert.deepEqual(keys, [
    { text: '中' },
    { text: '文' },
    'up',
    'down',
    'right',
    'left',
    'tab',
    'enter',
    'backspace',
    'ctrl-c',
    'esc',
    { text: '两行 q', paste: true },
  ]);
  pass('CJK / emoji / ANSI / graphemes / split UTF-8 / split arrows / Esc / Ctrl-C / paste');

  const events = [];
  const controls = new Input((key) => events.push(key));
  controls.push(Buffer.from('\x1b[<0;10;5M\x1b[<0;10;5m\x1b[>1;2:3c\x1b[=2 $x\x1bx\x1ba\x1b中'));
  controls.push(Buffer.from('\x1b]11;rgb:ffff/0000/aaaa\x07\x1bPqax\x07'));
  for (const byte of Buffer.from('\x1b[<35;1;2M\x1b]0;title x\x1b\\\x1bP1$rxy\x1b\\'))
    controls.push(Buffer.from([byte]));
  assert.deepEqual(events.splice(0), [{ kind: 'mouse', action: 'click', col: 9, row: 4 }]);
  for (const byte of Buffer.from('\x1b[<0;1;1M\x1b[<64;140;18M\x1b[<65;2;6M'))
    controls.push(Buffer.from([byte]));
  assert.deepEqual(events.splice(0), [
    { kind: 'mouse', action: 'click', col: 0, row: 0 },
    { kind: 'mouse', action: 'wheelUp', col: 139, row: 17 },
    { kind: 'mouse', action: 'wheelDown', col: 1, row: 5 },
  ]);
  pass('SGR split clicks and wheel up/down use zero-based terminal cells');
  for (const code of [66, 67, 68, 69]) {
    for (const byte of Buffer.from(`\x1b[<${code};10;5M`)) controls.push(Buffer.from([byte]));
    assert.deepEqual(events.splice(0), [
      { kind: 'mouse', action: code % 2 ? 'wheelRight' : 'wheelLeft', col: 9, row: 4 },
    ]);
  }
  for (const report of ['\x1b[M a!', '\x1b[M#1&']) {
    controls.push(Buffer.from(report));
    for (let i = 1; i < report.length; i++) {
      controls.push(Buffer.from(report.slice(0, i)));
      controls.push(Buffer.from(report.slice(i)));
    }
    for (const byte of Buffer.from(report)) controls.push(Buffer.from([byte]));
  }
  assert.deepEqual(events, []);
  controls.push(Buffer.from([27, 91, 77, 32, 0xc2, 0xa2, 106]));
  controls.push(Buffer.from('\x1b[M a'));
  await sleep(65);
  controls.push(Buffer.from('k\x1b[200~\x1b[M a!\x1b[201~'));
  assert.deepEqual(events.splice(0), [{ text: 'j' }, { text: 'k' }, { text: ' [M a!', paste: true }]);
  pass('horizontal and Shift wheels; X10 split, raw bytes, timeout and bracketed paste isolation');
  controls.push(Buffer.from('\x1b[<0;0;1M\x1b[<1;1;1M\x1b[<2;3;5M\x1b[<32;4;3M\x1b[<64;1;1m\x1b[<0;3;1x'));
  controls.push(Buffer.from('j\x1b[A\x1b[6~'));
  assert.deepEqual(events, [{ text: 'j' }, 'up', 'pageDown']);
  controls.dispose();
  pass(
    'SGR releases/drag/other buttons, private CSI, OSC/DCS (BEL and split ST) and Meta chords emit no commands',
  );

  const node = {
    id: 'login',
    title: '用户登录',
    child_board_id: 'form',
    anchors: [{ path: 'app.ts' }],
    trace: [
      { stage: '前端', title: '读取表单' },
      { stage: '服务端', title: '提交登录' },
    ],
    error_cases: [
      { condition: '未填写', message: '请输入用户名' },
      { condition: '错误', code: 'E401', message: '密码错误' },
    ],
  };
  const journey = {
    board_id: 'journey',
    title: '使用流程',
    nodes: [
      node,
      { id: 'home', title: '打开首页', state_effect: 'return', return_target: '首页' },
      { id: 'stay', title: '输入框', state_effect: 'inline' },
      { id: 'cancel', title: '取消', state_effect: 'silent', planned: true },
    ],
    edges: [{ source: 'login', target: 'home' }],
  };
  const live = {
    board_id: 'live',
    title: '服务架构',
    nodes: [
      { id: 'a', title: '入口', layer: '客户端' },
      { id: 'b', title: '接口', layer: '服务端' },
    ],
    edges: [{ source: 'a', target: 'b', kind: 'call' }],
  };
  const form = {
    board_id: 'form',
    title: '提交表单',
    dimension: 'journey',
    nodes: [{ id: 'save', title: '确认登录' }],
    edges: [],
  };
  const run = {
    id: 'one',
    harness: 'Codex',
    title: '登录体验',
    status: 'running',
    updated_at: '2026',
    macro_summary: '正在改善登录流程',
    phases: ['explore', 'implement', 'verify'].map((kind) => ({
      kind,
      title: kind,
      status: 'ok',
      summary: '已完成',
    })),
    touched_modules: [{ board_id: 'journey', node_id: 'login', title: '登录', span_count: 2 }],
    spans: [{ title: 'raw-command', tool_name: 'shell', status: 'ok' }],
  };
  const snapshot = {
    project_id: 'abc',
    project_name: '测试🧑‍💻项目\x1b[2J',
    boards: { journey, live, form },
    runs: [run],
    node_freshness: {},
    live_activity: { node_matches: { 'journey:login': { is_actively_touched: true } } },
    requests: [
      {
        id: 'req',
        revision: 4,
        state: 'review',
        board_id: 'journey',
        node_id: 'login',
        instruction: '改善提示',
      },
    ],
    instance_id: 'daemon',
    stream_id: 's1',
    seq: 7,
    is_demo: false,
  };
  const writes = [];
  const api = {
    file: async () => ({
      kind: 'file',
      content: 'const a = 1;\n焦点行\n\x1b[?1049l',
      start_line: 40,
      focus_line: 41,
    }),
    diff: async () => ({ stats: { additions: 1, deletions: 1 }, diff: '-旧\n+新' }),
    search: async () => ({
      hits: [
        { board_id: 'form', node_id: 'save', snippet: '命中表单' },
        { snippet: '未归类', anchor: { path: 'other.ts', line: 1 } },
      ],
    }),
    createRequest: async (d) => writes.push(d),
    updateRequest: async (m, state) => writes.push([m.revision, state]),
    rescan: async () => writes.push('R'),
  };
  await interactions(snapshot, api);
  await liveFocus(snapshot, api);
  await panelsAndTree(snapshot, api);
  await driftViews(snapshot, api);
  await originalText(snapshot, api);
  await shellPolish(snapshot, api);
  await clientLimits(snapshot);
  const state = new State(snapshot, api);
  state.connected = true;
  assert.equal(state.view, 'work');
  frames(state, /① 调研.*② 改造.*③ 验证/);
  const work = render(state, 56, 24).join('\n');
  assert.match(work, /正在改善登录流程/);
  assert.match(work, /涉及模块/);
  assert.doesNotMatch(work, /raw-command/);
  await press(state, 'e');
  assert(state.spansExpanded);
  await press(state, 'd');
  frames(state, /raw-command/);
  await press(state, 'esc');
  await press(state, 'e');
  assert(!state.spansExpanded);
  await press(state, '2');
  assert.equal(state.view, 'journey');
  frames(state, /近期编辑/);
  for (const width of [48, 56, 79]) assert.match(render(state, width, 24).at(-1), /q 退出$/);
  for (const [id, hint] of [
    ['login', 'AI 待确认'],
    ['home', '↺ 回到首页'],
    ['stay', '⟳ 原地生效'],
    ['cancel', '静默忽略'],
    ['cancel', '规划中'],
  ]) {
    await clickNode(state, id);
    assert(render(state, 80, 24).at(-1).includes(hint), hint);
  }
  await clickNode(state, 'login');
  await press(state, ' ');
  assert(state.collapsedIds.has('login'));
  render(state, 80, 24);
  await press(state, 'z');
  assert(!state.collapsedIds.has('login'));
  await press(state, 'enter');
  frames(state, /使用流程 › 提交表单/);
  await press(state, 'd');
  assert.equal(state.panel.kind, 'detail');
  await press(state, 'esc');
  assert.equal(state.board, form);
  await press(state, 'esc');
  assert.equal(state.board, journey);
  await press(state, 'd');
  frames(state, /黑盒透视/);
  await press(state, 'v');
  frames(state, />\s*41 │ 焦点行/);
  await press(state, 'g');
  frames(state, /git diff/);
  const diff = render(state, 56, 24, true).join('\n');
  assert.match(diff, /\x1b\[32m\+新/);
  assert.match(diff, /\x1b\[31m-旧/);
  const commands = new Input((key) => {
    void state.handle(key);
  });
  commands.push(Buffer.from('\x1bx'));
  commands.dispose();
  assert.equal(state.panel.kind, 'diff');
  assert.equal(writes.length, 0);
  state.update({ ...snapshot, requests: [{ ...snapshot.requests[0], revision: 5 }] });
  await press(state, 'x');
  assert.deepEqual(writes.pop(), [4, 'open']);
  await press(state, 'r');
  await press(state, 'tab');
  await press(state, 'tab');
  await state.handle({ text: '请改成中文' });
  frames(state, /密码错误/);
  frames(state, /范围：只改这条 E401 提示/);
  await press(state, 'enter');
  assert.deepEqual(writes.pop(), {
    board_id: 'journey',
    node_id: 'login',
    instruction: '请改成中文',
    error_case_index: 1,
    scope_label: '只改这条 E401 提示',
    target_message: '密码错误',
  });
  async function checkScope(label, tabs = 0) {
    await press(state, 'r');
    for (let i = 0; i < tabs; i++) await press(state, 'tab');
    frames(state, new RegExp(`范围：${label}`));
    await state.handle({ text: '调整' });
    await press(state, 'enter');
    assert.deepEqual(writes.pop(), {
      board_id: 'journey',
      node_id: state.row.node.id,
      scope_label: label,
      instruction: '调整',
    });
  }
  await checkScope('全部 2 条提示', 3);
  await clickNode(state, 'home');
  await checkScope('整个步骤');
  state.update({ ...snapshot, node_freshness: { 'journey:home': { state: 'planned' } } });
  await checkScope('实现该规划模块');
  state.update(snapshot);
  await clickNode(state, 'cancel');
  await checkScope('实现该规划模块');
  await press(state, '2');
  await press(state, 'r');
  await press(state, 'tab');
  await state.handle({ text: '更正' });
  state.update({
    ...snapshot,
    boards: { ...snapshot.boards, journey: { ...journey, nodes: [{ ...node, error_cases: [] }] } },
  });
  await press(state, 'enter');
  assert.match(state.notice, /提示已变化/);
  assert.equal(writes.length, 0);
  await press(state, 'esc');
  state.update(snapshot);
  await press(state, '/');
  frames(state, /全局搜索/);
  await state.handle({ text: '登录' });
  await press(state, 'enter');
  frames(state, /命中表单/);
  await press(state, 'down');
  await press(state, 'enter');
  await press(state, 'g');
  await press(state, 'a');
  assert.equal(writes.length, 0);
  assert.match(state.notice, /地图/);
  await press(state, 'esc');
  await press(state, '/');
  await state.handle({ text: '登录' });
  await press(state, 'enter');
  await press(state, 'enter');
  assert.equal(state.row.node.id, 'save');
  await press(state, 'esc');
  assert.equal(state.board, journey);
  await press(state, 'tab');
  assert.equal(state.view, 'arch');
  frames(state, /客户端 → 服务端/);
  await press(state, 'd');
  frames(state, /调用 → 接口/);
  await press(state, 'esc');
  await press(state, '?');
  frames(state, /快捷键/);
  await press(state, 'esc');
  for (const [key, view] of [
    ['1', 'work'],
    ['3', 'arch'],
    ['2', 'journey'],
  ]) {
    await press(state, key);
    assert.equal(state.view, view);
  }
  for (const w of [1, 2, 7, 30, 49, 80, 97, 142]) bounds(render(state, w, 12), w, 12);
  assert.equal(new State({ ...snapshot, runs: [], boards: { live } }, api).view, 'arch');
  const demo = new State({ ...snapshot, is_demo: true, runs: [] }, api);
  demo.connected = true;
  for (const k of ['r', 'a', 'x', 'R']) {
    await press(demo, k);
    assert.match(demo.notice, /只读/);
    assert(!demo.panel);
  }
  assert.equal(writes.length, 0);
  pass(
    'responsive tabs, overlays, trace, module jump, scope, revision pinning, demo, clean text and cell bounds',
  );

  const publishes = [];
  let release;
  const feed = new LiveFeed(
    {
      project: 'abc',
      boards: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    },
    snapshot,
    (d) => publishes.push(d),
    () => {},
  );
  const push = (seq, extra = {}) => feed.accept({ ...snapshot, seq, type: 'runs_updated', ...extra });
  push(6);
  push(7);
  push(8, { project_id: 'other' });
  push(8);
  push(8);
  push(10);
  assert.deepEqual(
    publishes.map((s) => s.seq),
    [8],
  );
  push(0, { type: 'snapshot', instance_id: 'restart', stream_id: 's2' });
  release({ ...snapshot, seq: 11 });
  await sleep(1);
  push(12, { type: 'snapshot' });
  assert.deepEqual(
    publishes.map((s) => s.seq),
    [8, 0],
  );
  feed.close();
  pass('duplicate / out-of-order / foreign frames ignored, retired stream and late gap GET discarded');

  // A second frame can arrive while a damaged board is being reloaded. Do not
  // briefly publish the stale replacement or start overlapping downloads.
  const pending = [],
    repaired = [];
  const racing = new LiveFeed(
    { project: snapshot.project_id, boards: () => new Promise((resolve) => pending.push(resolve)) },
    snapshot,
    (s) => repaired.push(s.seq),
    () => {},
  );
  racing.accept({ ...snapshot, type: 'board_updated', seq: 8, boards: { journey: { edges: [] } } });
  racing.accept({ ...snapshot, type: 'requests_updated', seq: 9 });
  assert.equal(pending.length, 1);
  pending.shift()({ ...snapshot, seq: 8 });
  await until('newer recovery watermark', () => pending.length === 1);
  assert.deepEqual(repaired, []);
  pending.shift()({ ...snapshot, seq: 9 });
  await until('caught up with newer frame', () => repaired.length > 0);
  assert.deepEqual(repaired, [9]);
  racing.close();
  pass('concurrent updates during board repair coalesce; only the latest snapshot is published');

  const wss = new WS.WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  const client = new Client(wss.address().port, '路径 / ?');
  const online = [];
  const streams = [];
  const reconnect = new LiveFeed(
    client,
    { ...snapshot, project_id: client.project },
    (s) => streams.push(s.stream_id),
    (ready) => online.push(ready),
  );
  const handshakes = [];
  wss.on('connection', (ws, req) => {
    handshakes.push(req);
    ws.send(
      JSON.stringify({
        ...snapshot,
        project_id: client.project,
        type: 'snapshot',
        stream_id: 'ws' + handshakes.length,
        seq: 0,
      }),
    );
    if (handshakes.length === 1) ws.close(1012);
  });
  try {
    reconnect.start();
    await until('WS reconnect', () => streams.length >= 2);
    assert.deepEqual(streams, ['ws1', 'ws2']);
    assert.deepEqual(online, [true, false, true]);
    for (const req of handshakes) {
      assert.equal(req.headers.host, `127.0.0.1:${client.port}`);
      assert.equal(req.headers.origin, undefined);
      assert.equal(req.url, `/ws?project_id=${encodeURIComponent(client.project)}`);
    }
    pass('loopback WS headers, encoded project ID and auto-reconnect after service restart');
  } finally {
    reconnect.close();
    client.close();
    for (const ws of wss.clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
  }
}

function tree(dir) {
  return readdirSync(dir, { recursive: true })
    .sort()
    .map((p) => {
      const path = join(dir, p);
      const st = statSync(path);
      return [
        p,
        st.mode,
        st.mtimeMs,
        st.isDirectory() ? null : createHash('sha256').update(readFileSync(path)).digest('hex'),
      ];
    });
}
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

// Exercise a real pseudo-terminal when Python's POSIX stdlib is available. Compare the
// original terminal flags after the process exits, not just the escape sequences.
function tty(env, bin, repo) {
  if (process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0) {
    console.log('SKIP optional PTY checks (requires POSIX python3)');
    return;
  }
  const program = String.raw`
import os, pty, termios, subprocess, select, time, sys, signal, fcntl, struct, re, unicodedata
for action in ['q','ctrl-c','SIGTERM','SIGINT','SIGHUP','exit']:
    master, slave = pty.openpty()
    def size(cols):
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH',24,cols,0,0))
    size(56)
    before = termios.tcgetattr(slave)
    args = sys.argv[1:]
    if action=='exit':
        # Bypass the normal async finally block to exercise synchronous exit cleanup.
        args[1:1] = ['--import', "data:text/javascript,process.once('SIGUSR2',()=>process.exit(17))"]
    child = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave)
    buf = bytearray()
    def wait_for(text):
        end = time.monotonic()+10
        while text not in buf and time.monotonic()<end:
            if select.select([master],[],[],0.1)[0]: buf.extend(os.read(master,65536))
            elif child.poll() is not None: break
        assert text in buf, (text,bytes(buf[-800:]))
    try:
        wait_for('实时'.encode())
        assert b'\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1000h\x1b[?1006h' in buf
        assert not termios.tcgetattr(slave)[3] & termios.ICANON
        if action=='q':
            for key, label in [('d','请输入用户名'),('v','新版本任务包'),('g','旧版本锚点'),('r测试中文','测试中文'),('\x1b','真实流程')]:
                buf.clear()
                os.write(master,key.encode())
                wait_for(label.encode())
        buf.clear()
        size(128)
        child.send_signal(signal.SIGWINCH)
        wait_for('选卡片'.encode())
        if action=='q':
            # Find [3 系统架构] in the newest drawn top row of this 128-column frame and click it
            # (frames start with \x1b[1;1H\x1b[2K); then clear the buffer for the next frame.
            row = ''
            for part in reversed(bytes(buf).split(b'\x1b[1;1H')):
                text = re.sub(rb'\x1b\[[0-9;?]*[A-Za-z]', b'', part.split(b'\x1b[2;1H')[0]).decode('utf8', 'replace')
                if '[3' in text:
                    row = text
                    break
            assert row, bytes(buf[-400:])
            col = 0
            for ch in row[:row.index('[3')]:
                col += 2 if unicodedata.east_asian_width(ch) in 'WF' else 1
            buf.clear()
            os.write(master,f'\x1b[<0;{col+3};1M\x1b[<0;{col+3};1m'.encode())
            wait_for('▸[3 系统架构]'.encode())
        if action=='exit': child.send_signal(signal.SIGUSR2)
        elif action.startswith('SIG'): child.send_signal(getattr(signal,action))
        else: os.write(master,b'q' if action=='q' else b'\x03')
        wait_for(b'\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l')
        assert child.wait(timeout=5)==(17 if action=='exit' else 0)
        assert termios.tcgetattr(slave)[3]==before[3]
    finally:
        if child.poll() is None: child.kill();child.wait()
        os.close(master);os.close(slave)
`;
  execFileSync('python3', ['-c', program, process.execPath, bin, 'tui', repo], {
    env,
    timeout: 65000,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  pass(
    'real PTY detail/source/diff/Chinese draft/cancel, 56 → 128, SGR mouse, paste, raw/cooked, screen and cursor restored on q, Ctrl-C, SIGTERM, SIGINT, SIGHUP and direct exit',
  );
}

async function integration() {
  const bin = join(root, 'cli/bin/glasspipe.mjs');
  const server = join(root, 'server/dist/server.js');
  if (!existsSync(server))
    execFileSync('npm', ['run', 'build', '--prefix', 'server'], { cwd: root, stdio: 'inherit' });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = realpathSync(mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'gp-tui-')));
  const repo = join(tmp, '-终端 实例'),
    home = join(tmp, 'home');
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    LANG: 'en_US.UTF-8',
    PIPELINE_STATE_DIR: join(tmp, 'state'),
    GLASSPIPE_SERVER_MODULE: server,
    PIPELINE_CODEX_DIR: join(home, 'codex'),
    PIPELINE_CLAUDE_DIR: join(home, 'claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
  };
  const cli = (args, code = 0, cwd = tmp) => {
    const result = spawnSync(process.execPath, [bin, ...args], {
      env,
      cwd,
      timeout: 20000,
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    assert.equal(result.status, code, `${args.join(' ')}: ${result.stderr}`);
    return code ? result.stderr : result.stdout;
  };
  const status = () => JSON.parse(cli(['status', '--json']));
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  let api, feed, socket, transport, mcp;
  try {
    mkdirSync(home);
    mkdirSync(repo);
    // A fixed branch name: the top bar (and the PTY click below) never depends on git defaults.
    git('init', '-q', '-b', 'main');
    const path = '入口 文件.ts';
    writeFileSync(join(repo, path), '// 文件\nexport const login = "旧版本锚点";\n');
    git('add', '--', path);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
    writeFileSync(join(repo, path), '// 文件\nexport const login = "新版本任务包";\n');
    const before = tree(repo);
    assert.match(cli(['tui', repo], 2), /--once/);
    for (const bad of [
      ['--view', 'bad'],
      ['--width', '0'],
      ['--height', 'a'],
      ['--port', '66000'],
      ['--json'],
      ['one', 'two'],
    ])
      cli(['tui', '--once', ...bad], 2);
    cli(['tui', '--once', join(tmp, 'missing')], 5);
    assert(!existsSync(env.PIPELINE_STATE_DIR));
    const first = cli(['tui', '--once', '--port', String(port), '--', '-终端 实例']);
    assert.match(first, /终端 实例/);
    assert.match(first, /▸\[2 用户全流程/);
    const initial = status();
    assert.equal(initial.port, port);
    const reg = JSON.parse(cli([repo, '--no-open', '--json']));
    const id = reg.project_id;
    assert.equal(reg.project_dir, repo);
    api = new Client(port, id);
    const start = await api.boards();
    assert.equal(start.project_id, id);
    const framesSeen = [];
    let connected = false;
    feed = new LiveFeed(
      api,
      start,
      (s) => framesSeen.push(s),
      (ready) => {
        connected = ready;
      },
    );
    feed.start();
    await until('first WS snapshot', () => connected);
    pass(
      'non-TTY and invalid arguments, -- separator, first --once starts isolated daemon, existing open reuses it',
    );
    transport = new StreamableHTTPClientTransport(
      new URL(`${base}/mcp?project_id=${encodeURIComponent(id)}`),
    );
    mcp = new McpClient({ name: 'tui-test', version: '1.0.0' });
    await mcp.connect(transport, { timeout: 10000 });
    const tool = async (name, args) => {
      const reply = await mcp.callTool({ name, arguments: { ...args, project_id: id } }, undefined, {
        timeout: 15000,
      });
      assert(!reply.isError, JSON.stringify(reply.content).slice(0, 500));
      return reply.structuredContent ?? JSON.parse(reply.content[0].text);
    };
    const target = { board_id: 'journey', node_id: 'login' };
    await tool('sync_pipeline', {
      board_id: 'journey',
      dimension: 'journey',
      title: '真实流程',
      view_mode: 'tree',
      nodes: [
        {
          id: 'login',
          title: '登录账户',
          anchors: [{ path, symbol: 'login' }],
          error_cases: [{ condition: '未填写', code: 'E400', message: '请输入用户名' }],
        },
      ],
      edges: [],
    });
    await until('WS board_updated', () => framesSeen.some((s) => s.boards.journey?.nodes[0]?.id === 'login'));
    const source = await api.file({ path, symbol: 'login' });
    assert.equal(source.focus_line, 2);
    assert.match(source.content, /新版本/);
    const diff = await api.diff(path);
    assert.match(diff.diff, /^-.*旧版本/m);
    assert.match(diff.diff, /^\+.*新版本/m);
    assert((await api.search('登录账户')).hits.some((h) => h.node_id === 'login'));
    const { request: created } = await api.createRequest({
      ...target,
      scope_label: '只改这条 E400 提示',
      error_case_index: 0,
      target_message: '请输入用户名',
      instruction: '改进提示',
    });
    assert.equal(created.revision, 1);
    assert.equal(created.state, 'open');
    await until('live request', () => framesSeen.some((s) => s.requests.some((r) => r.id === created.id)));
    const complete = async () => {
      const request_id = created.id;
      const claimed = await tool('claim_request', { request_id, agent: 'tui-test' });
      assert.equal(claimed.request.state, 'claimed');
      await tool('complete_request', {
        request_id,
        expected_revision: claimed.request.revision,
        summary: '已改进',
        files_changed: [path],
      });
      const review = (await api.boards()).requests.find((r) => r.id === request_id);
      assert.equal(review.state, 'review');
      assert.deepEqual(review.files_changed, [path]);
      assert.match((await api.diff(path, review.base_commit)).diff, /新版本/);
      return review;
    };
    const review = await complete();
    const reopened = (await api.updateRequest(review, 'open')).request;
    assert.equal(reopened.state, 'open');
    assert.equal(reopened.revision, review.revision + 1);
    const again = await complete();
    await assert.rejects(
      api.updateRequest(review, 'done'),
      (e) => e.status === 409 && e.code === 'REQUEST_REVISION_CONFLICT',
    );
    const approved = (await api.updateRequest(again, 'done')).request;
    assert.equal(approved.state, 'done');
    const scan = await api.rescan();
    await until('rescan snapshot', () => framesSeen.some((s) => s.seq >= scan.seq));
    assert(framesSeen.every((s, i) => s.project_id === id && (!i || framesSeen[i - 1].seq < s.seq)));
    pass(
      'real WS + HTTP boards, source focus, git diff, search, create → MCP claim/complete → reopen → conflict → approve, rescan',
    );

    // Replay a real delta to a second consumer, deliberately omitting a published snapshot.
    socket = new WS(`${base.replace('http:', 'ws:')}/ws?project_id=${encodeURIComponent(id)}`);
    const received = [];
    socket.on('message', (raw) => received.push(JSON.parse(raw.toString())));
    await until('baseline', () => received[0]?.type === 'snapshot');
    await api.rescan();
    const second = await api.createRequest({
      ...target,
      scope_label: '整个步骤',
      instruction: '复查登录体验',
    });
    const match = () =>
      received.find(
        (f) => f.type === 'requests_updated' && f.requests.some((r) => r.id === second.request.id),
      );
    await until('second delta', match);
    const delta = match();
    assert(delta.seq > received[0].seq + 1);
    let recovered,
      reads = 0;
    const lagged = new LiveFeed(
      {
        project: id,
        boards: () => {
          reads++;
          return api.boards();
        },
      },
      received[0],
      (s) => {
        recovered = s;
      },
      () => {},
    );
    lagged.accept(delta);
    await until('rehydrate from real GET', () => recovered?.seq >= delta.seq);
    assert.equal(reads, 1);
    assert(recovered.requests.some((r) => r.id === second.request.id));
    lagged.close();
    socket.terminate();
    pass('real dropped frame → one full GET → latest request recovered');
    const out = cli(['tui', repo, '--once', '--width', '80', '--height', '28']);
    assert.match(out, /真实流程/);
    assert.match(out, /登录账户/);
    assert.doesNotMatch(out, /\x1b/);
    assert.doesNotMatch(out, banned);
    bounds(out.slice(0, -1).split('\n'), 80, 28);
    assert.match(cli(['tui', '--once', '--view', 'arch'], 0, repo), /▸\[3 系统架构/);
    // One Git frame waits for the selected file's diff: real changed lines, never the loading text.
    for (let i = 0; i < 3; i++) {
      const git = cli(['tui', '--once', '--view', 'git', '--width', '120', '--height', '18'], 0, repo);
      assert.doesNotMatch(git, /正在读取差异/, git);
      assert.match(git, /入口 文件\.ts/, git);
      // Inside the preview box (the left column may be at a box border on that row).
      assert.match(git, /│-export const login = /, git);
      assert.match(git, /│\+export const login = /, git);
      assert.doesNotMatch(git, /\x1b/);
      bounds(git.slice(0, -1).split('\n'), 120, 18);
    }
    tty(env, bin, repo);
    const { run } = await tool('start_run', { harness: 'TUI', title: '回归登录流程' });
    await tool('record_span', {
      run_id: run.id,
      ...target,
      tool_kind: 'file',
      tool_name: 'read',
      title: '阅读登录逻辑',
      input_summary: 'raw-only-input',
    });
    await until('WS runs_updated', () =>
      framesSeen.some((s) => s.runs.some((r) => r.id === run.id && r.spans.length)),
    );
    const work = cli(['tui', repo, '--once', '--width', '56', '--height', '24']);
    assert.match(work, /▸\[1 工作白盒/);
    assert.match(work, /回归登录流程/);
    assert.match(work, /涉及模块/);
    assert.match(work, /登录账户/);
    assert.doesNotMatch(work, /raw-only-input/);
    pass('real MCP run + span → WS update, default work tab + module, raw input collapsed');
    assert.equal(status().instance_id, initial.instance_id);
    assert.deepEqual(tree(repo), before);
    pass(
      'black-box 80×28 --once, default cwd, CLI exit preserves daemon and observed repository including .git',
    );
  } finally {
    socket?.terminate();
    feed?.close();
    api?.close();
    await transport?.terminateSession().catch(() => {});
    await mcp?.close().catch(() => {});
    // Only the test harness owns this isolated daemon. A TUI never sends stop.
    try {
      if (existsSync(join(env.PIPELINE_STATE_DIR, 'daemon.json'))) cli(['stop', '--json']);
    } finally {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
await units();
await integration();
