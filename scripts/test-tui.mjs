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
    assert.doesNotMatch(stripAnsi(row), banned);
    assert.doesNotMatch(stripAnsi(row), /[\x00-\x1f\x7f-\x9f]/);
  }
}
function frames(state, expected) {
  for (const [w, h] of [
    [56, 24],
    [128, 36],
    [48, 18],
    [95, 24],
    [96, 24],
  ]) {
    const rows = render(state, w, h, true);
    bounds(rows, w, h);
    if (expected) assert.match(stripAnsi(rows.join('\n')), expected);
  }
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
      { condition: '错误', message: '密码错误' },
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
    project_name: '测试🧑‍💻项目\x1b[2J锚点',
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
  const state = new State(snapshot, api);
  state.connected = true;
  assert.equal(state.view, 'work');
  frames(state, /① 调研.*② 改造.*③ 验证/);
  const work = render(state, 56, 24).join('\n');
  assert.match(work, /正在改善登录流程/);
  assert.match(work, /涉及模块/);
  assert.doesNotMatch(work, /raw-command/);
  await press(state, 'e');
  frames(state, /raw-command/);
  await press(state, 'e');
  await press(state, 'enter');
  await press(state, 'enter');
  assert.equal(state.view, 'journey');
  frames(state, /近期编辑/);
  const tree = render(state, 56, 24).join('\n');
  for (const hint of ['AI 待确认', '↺ 回到首页', '⟳ 原地生效', '静默忽略', '规划中'])
    assert(tree.includes(hint), hint);
  await press(state, 'h');
  assert.equal(state.rows.length, 3);
  await press(state, 'right');
  assert.equal(state.rows.length, 4);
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
  state.update({ ...snapshot, requests: [{ ...snapshot.requests[0], revision: 5 }] });
  await press(state, 'x');
  assert.deepEqual(writes.pop(), [4, 'open']);
  await press(state, 'r');
  await press(state, 'tab');
  await press(state, 'tab');
  await state.handle({ text: '请改成中文' });
  frames(state, /密码错误/);
  await press(state, 'enter');
  assert.deepEqual(writes.pop(), {
    board_id: 'journey',
    node_id: 'login',
    instruction: '请改成中文',
    error_case_index: 1,
    scope_label: '提示 2',
    target_message: '密码错误',
  });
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
  frames(state, /调用 → 接口/);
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
import os, pty, termios, subprocess, select, time, sys, signal, fcntl, struct
for action in ['q','ctrl-c','SIGTERM','SIGINT']:
    master, slave = pty.openpty()
    def size(cols):
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH',24,cols,0,0))
    size(56)
    before = termios.tcgetattr(slave)
    child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
    buf = bytearray()
    def wait_for(text):
        end = time.monotonic()+10
        while text not in buf and time.monotonic()<end:
            if select.select([master],[],[],0.1)[0]: buf.extend(os.read(master,65536))
            elif child.poll() is not None: break
        assert text in buf, (text,bytes(buf[-800:]))
    try:
        wait_for('实时'.encode())
        assert b'\x1b[?1049h\x1b[?25l' in buf
        assert not termios.tcgetattr(slave)[3] & termios.ICANON
        if action=='q':
            for key, label in [('d','请输入用户名'),('v','新版本'),('g','旧版本'),('r测试中文','测试中文'),('\x1b','真实流程')]:
                buf.clear()
                os.write(master,key.encode())
                wait_for(label.encode())
        buf.clear()
        size(128)
        child.send_signal(signal.SIGWINCH)
        wait_for(('─'*128).encode())
        if action.startswith('SIG'): child.send_signal(getattr(signal,action))
        else: os.write(master,b'q' if action=='q' else b'\x03')
        wait_for(b'\x1b[?25h\x1b[?1049l')
        assert child.wait(timeout=5)==0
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
    'real PTY detail/source/diff/Chinese draft/cancel, 56 → 128, raw/cooked, screen and cursor restored on q, Ctrl-C, SIGTERM and SIGINT',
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
    git('init', '-q');
    const path = '入口 文件.ts';
    writeFileSync(join(repo, path), '// 文件\nexport const login = "旧版本";\n');
    git('add', '--', path);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
    writeFileSync(join(repo, path), '// 文件\nexport const login = "新版本";\n');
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
    assert.match(first, /▸2 用户全流程/);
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
          error_cases: [{ condition: '未填写', message: '请输入用户名' }],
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
      scope_label: '提示 1',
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
    bounds(out.slice(0, -1).split('\n'), 80, 28);
    assert.match(cli(['tui', '--once', '--view', 'arch'], 0, repo), /▸3 系统架构/);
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
    assert.match(work, /▸1 工作白盒/);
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
