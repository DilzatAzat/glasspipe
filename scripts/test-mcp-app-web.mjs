#!/usr/bin/env node
// node scripts/test-mcp-app-web.mjs
// MCP Apps guest bridge (docs/CONTRACT.md §10.3) against a stubbed postMessage host.
// Bundles web/src with the web workspace's esbuild; needs `npm install --prefix web`.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const web = join(root, 'web')
const require = createRequire(join(web, 'package.json'))
const { build } = require('esbuild')
const BANNED = ['锚点', '处待核对', '定位失效', '扫描发现', '分支续接', '任务包', '存为备忘']

const out = mkdtempSync(join(tmpdir(), 'gp-mcp-app-web-'))
process.on('exit', () => rmSync(out, { recursive: true, force: true }))
await build({
  stdin: {
    contents:
      "export * from './src/mcpApp'\n" +
      "export { hostRead, hostMutate, ApiError } from './src/transport'\n" +
      "export { chatMessage } from './src/NodeInspector'\n" +
      "export { createSession } from './src/useBoards'\n" +
      "export { initialFocus } from './src/App'",
    resolveDir: web,
    loader: 'tsx',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: join(out, 'guest.cjs'),
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'empty' },
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
})

// Any use of these from the guest is a contract violation (§10.3: sandboxed `origin: "null"`).
const forbidden = []
globalThis.fetch = (...a) => {
  forbidden.push(['fetch', a[0]])
  throw new Error('fetch is not allowed')
}
globalThis.WebSocket = class {
  constructor(url) {
    forbidden.push(['WebSocket', url])
    throw new Error('WebSocket is not allowed')
  }
}
const historyTrap = {
  pushState: (...a) => forbidden.push(['pushState', a]),
  replaceState: (...a) => forbidden.push(['replaceState', a]),
}
globalThis.history = historyTrap

const observers = []
globalThis.ResizeObserver = class {
  constructor(cb) {
    this.cb = cb
    this.targets = []
    this.disconnected = false
    observers.push(this)
  }
  observe(el) {
    this.targets.push(el)
  }
  disconnect() {
    this.disconnected = true
  }
}

function fakeDocument() {
  const listeners = new Map()
  const props = new Map()
  const documentElement = {
    dataset: {},
    scrollHeight: 640,
    clientWidth: 720,
    style: {
      colorScheme: '',
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
  }
  return {
    props,
    documentElement,
    visibilityState: 'visible',
    addEventListener: (t, fn) => listeners.set(t, [...(listeners.get(t) ?? []), fn]),
    removeEventListener: (t, fn) => listeners.set(t, (listeners.get(t) ?? []).filter((f) => f !== fn)),
    listeners: (t) => listeners.get(t) ?? [],
    fire(t) {
      for (const fn of listeners.get(t) ?? []) fn()
    },
  }
}

const guest = require(join(out, 'guest.cjs'))
const { createMcpAppTransport, hostVariables, loopbackUrl, toolEnvelope, chatMessage, ApiError, createSession, initialFocus, RPC_TIMEOUT_MS } = guest
// createSession schedules through window.setTimeout; resolve it at call time so mock timers apply.
globalThis.window ??= globalThis
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
}

const snapshot = (seq, extra = {}) => ({
  version: 1,
  project_id: 'proj-a',
  project_name: 'Alpha',
  project_dir: '/work/alpha',
  instance_id: 'i1',
  stream_id: 's1',
  seq,
  is_demo: false,
  head_commit: null,
  projects: [],
  requests: [],
  runs: [],
  mcp_connected: true,
  mcp_clients: [],
  boards: { journey: { board_id: 'journey', title: 'J', nodes: [{ id: 'n1', title: 'Step' }], edges: [] } },
  node_freshness: {},
  cold_start: null,
  live_activity: null,
  ...extra,
})
const ok = (data, project_id = 'proj-a') => {
  const env = { ok: true, project_id, data }
  return { structuredContent: env, content: [{ type: 'text', text: JSON.stringify(env) }] }
}

/** A stand-in MCP Apps host: answers `ui/initialize`, `tools/call`, `ui/open-link`, `ui/message`. */
function harness({ context = { theme: 'light' }, tools, options } = {}) {
  const doc = fakeDocument()
  globalThis.document = doc
  const sent = []
  const listeners = new Set()
  const target = {
    addEventListener: (t, fn) => t === 'message' && listeners.add(fn),
    removeEventListener: (t, fn) => t === 'message' && listeners.delete(fn),
  }
  const parent = { postMessage: (m, origin) => sent.push({ ...JSON.parse(JSON.stringify(m)), _origin: origin }) }
  const deliver = (data, source = parent) => {
    for (const fn of [...listeners]) fn({ data, source })
  }
  const reply = (id, result) => deliver({ jsonrpc: '2.0', id, result })
  const transport = createMcpAppTransport(target, parent, options)
  const calls = (name) => sent.filter((m) => m.method === 'tools/call' && (!name || m.params.name === name))
  const handshake = async () => {
    const init = sent.find((m) => m.method === 'ui/initialize')
    reply(init.id, { protocolVersion: '2026-01-26', hostInfo: { name: 'stub' }, hostCapabilities: {}, hostContext: context })
    await flush()
  }
  const toolResult = (params) => deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params })
  /** Answer every unanswered tools/call with `tools(name, args)`. */
  const answered = new Set()
  const serve = async (fn = tools) => {
    for (const m of calls()) {
      if (answered.has(m.id)) continue
      answered.add(m.id)
      reply(m.id, fn(m.params.name, m.params.arguments))
    }
    await flush()
  }
  return { doc, sent, deliver, reply, transport, calls, handshake, toolResult, serve, listeners, parent }
}
const bind = (h, meta = { snapshot: snapshot(3) }, structured = {}) =>
  h.toolResult({
    content: [{ type: 'text', text: 'Alpha · http://127.0.0.1:3100/?project=proj-a' }],
    structuredContent: {
      project_id: 'proj-a',
      project_name: 'Alpha',
      view: 'architecture',
      board_id: 'journey',
      node_id: 'n1',
      url: 'http://127.0.0.1:3100/?project=proj-a',
      ...structured,
    },
    _meta: meta ? { glasspipe: { project_id: 'proj-a', ...meta } } : undefined,
  })

test('handshake: ui/initialize first, then ui/notifications/initialized after the response', async () => {
  const h = harness({ context: { theme: 'dark', styles: { variables: { '--color-text-primary': '#eee' } } } })
  assert.equal(h.sent.length, 1)
  const [init] = h.sent
  assert.equal(init.jsonrpc, '2.0')
  assert.equal(init.method, 'ui/initialize')
  assert.equal(typeof init.id, 'number')
  assert.deepEqual(init.params, {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'glasspipe', version: '1.3.0' },
    appCapabilities: {},
  })
  assert.ok(!h.sent.some((m) => m.method === 'ui/notifications/initialized'), 'initialized must wait for the response')
  await h.handshake()
  assert.deepEqual(
    h.sent.map((m) => m.method),
    ['ui/initialize', 'ui/notifications/initialized'],
  )
  assert.equal(h.sent[1].id, undefined, 'initialized is a notification')
  assert.equal(h.doc.documentElement.dataset.theme, 'dark')
  assert.equal(h.doc.documentElement.dataset.host, 'mcp-app')
  assert.equal(h.doc.props.get('--color-text-primary'), '#eee')
  assert.deepEqual(h.transport.capabilities.mode, 'mcp-app')
  assert.equal(h.transport.capabilities.canSendMessage, true)
  assert.equal(h.transport.capabilities.canSwitchProject, false)
})

test('messages not sent by the parent window are ignored', async () => {
  const h = harness()
  const init = h.sent[0]
  const stranger = { postMessage() {} }
  h.deliver({ jsonrpc: '2.0', id: init.id, result: { hostContext: { theme: 'dark' } } }, stranger)
  h.deliver({ jsonrpc: '2.0', id: init.id, result: { hostContext: { theme: 'dark' } } }, null)
  await flush()
  assert.ok(!h.sent.some((m) => m.method === 'ui/notifications/initialized'))
  assert.equal(h.doc.documentElement.dataset.theme, undefined)
  bind({ ...h, toolResult: (p) => h.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: p }, stranger) })
  const states = []
  h.transport.subscribeHostState((s) => states.push(s.status))
  assert.deepEqual(states, ['loading'])
  // Non JSON-RPC payloads from the parent are ignored too.
  h.deliver({ type: 'state', generation: 9, status: 'ready', project_id: 'x' })
  h.deliver('not an object')
  assert.deepEqual(states, ['loading'])
  await h.handshake()
  assert.ok(h.sent.some((m) => m.method === 'ui/notifications/initialized'))
})

test('tool-result hydrates the first boards read from _meta with zero round-trips', async () => {
  const h = harness()
  await h.handshake()
  h.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-input',
    params: { arguments: { project_id: 'proj-a', view: 'runs', board_id: 'journey', node_id: 'n1' } },
  })
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  bind(h)
  const ready = states.at(-1)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.project_id, 'proj-a')
  assert.equal(ready.project_name, 'Alpha')
  assert.equal(ready.origin, 'http://127.0.0.1:3100')
  // The result's own target wins over the tool input.
  assert.deepEqual(ready.initialTarget, { view: 'architecture', board_id: 'journey', node_id: 'n1' })
  assert.equal(h.transport.apiOrigin(), 'http://127.0.0.1:3100')
  const first = await h.transport.request('/api/boards?project_id=proj-a')
  assert.equal(first.seq, 3)
  assert.equal(h.calls().length, 0, 'cached snapshot needs no tools/call')
  // The cache is served once; the next read goes to the host.
  const second = h.transport.request('/api/boards?project_id=proj-a')
  await flush()
  assert.equal(h.calls('glasspipe_app_read').length, 1)
  assert.deepEqual(h.calls()[0].params.arguments, { project_id: 'proj-a', op: 'boards' })
  await h.serve(() => ok(snapshot(4)))
  assert.equal((await second).seq, 4)
})

// The server's real result: compact structuredContent plus a human summary (never JSON text).
const summary = 'Alpha · 1 张地图：J · 0 条待确认 · 0 项运行中\nhttp://127.0.0.1:3100/?project=proj-a'

test('host strips only _meta: real structuredContent binds and the first boards read uses glasspipe_app_read', async () => {
  const h = harness()
  await h.handshake()
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  h.toolResult({
    content: [{ type: 'text', text: summary }],
    structuredContent: {
      project_id: 'proj-a', project_name: 'Alpha', view: 'journey', board_id: null, node_id: null,
      url: 'http://127.0.0.1:3100/?project=proj-a', is_demo: false, board_count: 1, run_count: 0, review_count: 0,
    },
  })
  assert.equal(states.at(-1).status, 'ready')
  assert.equal(states.at(-1).project_id, 'proj-a')
  assert.deepEqual(states.at(-1).initialTarget, { view: 'journey' }, 'null board/node are ignored')
  const read = h.transport.request('/api/boards?project_id=proj-a')
  await flush()
  assert.deepEqual(h.calls()[0].params, { name: 'glasspipe_app_read', arguments: { project_id: 'proj-a', op: 'boards' } })
  // Bridge tools may also come back with only the mirrored JSON text.
  const env = { ok: true, project_id: 'proj-a', data: snapshot(7) }
  h.reply(h.calls()[0].id, { content: [{ type: 'text', text: JSON.stringify(env) }] })
  assert.equal((await read).seq, 7)
})

test('host strips _meta and structuredContent: a clear error, never bound from the tool input', async () => {
  const h = harness()
  await h.handshake()
  h.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-input',
    params: { arguments: { project_id: 'proj-a', view: 'architecture', node_id: 'n1' } },
  })
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  h.toolResult({ content: [{ type: 'text', text: summary }] })
  assert.equal(states.at(-1).status, 'error')
  assert.match(states.at(-1).message, /无法打开项目地图/)
  await assert.rejects(h.transport.request('/api/boards?project_id=proj-a'), (e) => e.code === 'HOST_NOT_READY')
  assert.equal(h.calls().length, 0, 'nothing is read for a project the result did not name')
})

test('board and node ids of any length are kept (server only requires non-empty)', async () => {
  const h = harness()
  await h.handshake()
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  const long = 'n'.repeat(400)
  bind(h, { snapshot: snapshot(1) }, { board_id: 'b'.repeat(300), node_id: long })
  assert.equal(states.at(-1).initialTarget.node_id, long)
  assert.equal(states.at(-1).initialTarget.board_id.length, 300)
})

test('a tool-result for no project or an error result shows an error state', async () => {
  const h = harness()
  await h.handshake()
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  h.toolResult({ isError: true, content: [{ type: 'text', text: '找不到这个项目' }] })
  assert.equal(states.at(-1).status, 'error')
  assert.match(states.at(-1).message, /找不到这个项目/)
  await assert.rejects(h.transport.request('/api/boards'), (e) => e instanceof ApiError && e.code === 'HOST_NOT_READY')
})

test('8 reads and 5 writes map onto the whitelisted app tools with the bound project', async () => {
  const h = harness()
  await h.handshake()
  bind(h)
  await h.transport.request('/api/boards?project_id=proj-a') // consume the cache
  const reads = [
    ['/api/boards?project_id=proj-a', { op: 'boards' }],
    ['/api/file?path=src%2Fa.ts&around_line=4&project_id=proj-a', { op: 'file', args: { path: 'src/a.ts', around_line: '4' } }],
    ['/api/diff?path=a.ts&base=abc&project_id=proj-a', { op: 'diff', args: { path: 'a.ts', base: 'abc' } }],
    ['/api/search?q=login&project_id=proj-a', { op: 'search', args: { q: 'login' } }],
    ['/api/activity?project_id=proj-a', { op: 'activity' }],
    ['/api/requests?project_id=proj-a', { op: 'requests' }],
    ['/api/runs?project_id=proj-a', { op: 'runs' }],
    ['/api/runs/r%201?project_id=proj-a', { op: 'run', args: { run_id: 'r 1' } }],
  ]
  for (const [path, expected] of reads) {
    const pending = h.transport.request(path)
    await flush()
    const call = h.calls().at(-1)
    assert.deepEqual(call.params, { name: 'glasspipe_app_read', arguments: { project_id: 'proj-a', ...expected } }, path)
    await h.serve(() => ok(expected.op === 'boards' ? snapshot(5) : { kind: expected.op }))
    const data = await pending
    if (expected.op !== 'boards') assert.equal(data.kind, expected.op)
  }
  const body = { board_id: 'b', node_id: 'n', scope_label: 's', instruction: 'i' }
  const writes = [
    [['/api/requests?project_id=proj-a', { method: 'POST', body: JSON.stringify(body) }], { op: 'createRequest', body }],
    [['/api/requests/R%201?project_id=proj-a', { method: 'PATCH', body: JSON.stringify({ state: 'done', expected_revision: 2 }) }], { op: 'updateRequest', args: { request_id: 'R 1' }, body: { state: 'done', expected_revision: 2 } }],
    [['/api/requests/R-2?project_id=proj-a', { method: 'DELETE' }], { op: 'deleteRequest', args: { request_id: 'R-2' } }],
    [['/api/projects/rescan?project_id=proj-a', { method: 'POST' }], { op: 'rescan' }],
    [['/api/runs/run%2F9?project_id=proj-a', { method: 'DELETE' }], { op: 'deleteRun', args: { run_id: 'run/9' } }],
  ]
  for (const [[path, init], expected] of writes) {
    const pending = h.transport.request(path, init)
    await flush()
    const call = h.calls().at(-1)
    assert.deepEqual(call.params, { name: 'glasspipe_app_mutate', arguments: { project_id: 'proj-a', ...expected } }, path)
    assert.ok(!('project_id' in (call.params.arguments.args ?? {})) && !('project_id' in (call.params.arguments.body ?? {})))
    await h.serve(() => ok({ done: expected.op }))
    assert.equal((await pending).done, expected.op)
  }
})

test('illegal paths, methods and foreign projects are refused without contacting the host', async () => {
  const h = harness()
  await h.handshake()
  bind(h)
  const before = h.sent.length
  const refused = [
    h.transport.request('/api/projects'),
    h.transport.request('/api/projects/resolve', { method: 'POST', body: JSON.stringify({ project_dir: '/x' }) }),
    h.transport.request('/api/projects/active', { method: 'POST', body: '{}' }),
    h.transport.request('http://evil.example/api/boards'),
    h.transport.request('//evil.example/api/boards'),
    h.transport.request('/api/boards?project_id=a&project_id=b'),
    h.transport.request('/api/runs/a/spans'),
    h.transport.request('/api/requests?project_id=proj-a&x=1', { method: 'POST', body: '{}' }),
    h.transport.request('/api/requests', { method: 'PUT', body: '{}' }),
    h.transport.request('/api/requests', { method: 'POST', body: 'not json' }),
    h.transport.request('/api/boards', { method: 'GET', body: 'x' }),
  ]
  for (const p of refused) await assert.rejects(p, (e) => e instanceof ApiError && e.code === 'INVALID_INPUT' && e.retryable === false)
  await assert.rejects(h.transport.request('/api/boards?project_id=proj-b'), (e) => e.name === 'AbortError')
  await assert.rejects(
    h.transport.request('/api/requests/R?project_id=proj-b', { method: 'DELETE' }),
    (e) => e.name === 'AbortError',
  )
  assert.equal(h.sent.length, before)
})

test('tool errors become ApiError; writes are never retryable; reply for another project is dropped', async () => {
  const h = harness()
  await h.handshake()
  bind(h)
  await h.transport.request('/api/boards?project_id=proj-a')
  const read = h.transport.request('/api/file?path=.env&project_id=proj-a')
  const readChecked = assert.rejects(read, (e) => e instanceof ApiError && e.status === 403 && e.code === 'ACCESS_DENIED' && e.retryable === true)
  await flush()
  await h.serve(() => ({
    isError: true,
    structuredContent: { ok: false, status: 403, error: { error: 'denied', code: 'ACCESS_DENIED', project_id: 'proj-a', retryable: true } },
  }))
  await readChecked

  const write = h.transport.request('/api/requests/R?project_id=proj-a', { method: 'PATCH', body: JSON.stringify({ expected_revision: 1 }) })
  const writeChecked = assert.rejects(write, (e) => e instanceof ApiError && e.status === 409 && e.code === 'REQUEST_REVISION_CONFLICT' && e.retryable === false)
  await flush()
  const failure = { ok: false, status: 409, error: { error: 'conflict', code: 'REQUEST_REVISION_CONFLICT', retryable: true } }
  await h.serve(() => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(failure) }] }))
  await writeChecked
  assert.equal(h.calls('glasspipe_app_mutate').length, 1, 'a failed write is not resent')

  // JSON-RPC level failure from the host.
  const lost = h.transport.request('/api/requests/R?project_id=proj-a', { method: 'DELETE' })
  const lostChecked = assert.rejects(lost, (e) => e instanceof ApiError && e.code === 'HOST_ERROR' && e.retryable === false)
  await flush()
  h.deliver({ jsonrpc: '2.0', id: h.calls().at(-1).id, error: { code: -32000, message: 'boom' } })
  await lostChecked
  assert.equal(h.calls('glasspipe_app_mutate').length, 2)

  const mismatch = h.transport.request('/api/activity?project_id=proj-a')
  const mismatchChecked = assert.rejects(mismatch, (e) => e.name === 'AbortError')
  await flush()
  await h.serve(() => ok({}, 'proj-b'))
  await mismatchChecked
})

test('aborted signals cancel pending calls', async () => {
  const h = harness()
  await h.handshake()
  bind(h)
  const controller = new AbortController()
  const p = h.transport.request('/api/search?q=a&project_id=proj-a', { signal: controller.signal })
  controller.abort()
  await assert.rejects(p, (e) => e.name === 'AbortError')
  const pre = new AbortController()
  pre.abort()
  await assert.rejects(h.transport.request('/api/search?q=a', { signal: pre.signal }), (e) => e.name === 'AbortError')
})

test('host-context-changed switches light/dark and replaces host variables from the whitelist only', async () => {
  assert.deepEqual(
    hostVariables({
      variables: {
        '--color-background-primary': '#111',
        '--font-sans': "'Inter', system-ui",
        '--border-radius-md': '8px',
        '--color-text-primary': 'url(https://evil.example/x)',
        '--color-text-secondary': 'red; background: url(x)',
        '--color-border-primary': 'var(--other)',
        '--ink': '#000',
        '--color-ring-primary': 'image-set(x)',
        'color': 'red',
      },
    }),
    { '--color-background-primary': '#111', '--font-sans': "'Inter', system-ui", '--border-radius-md': '8px' },
  )
  const h = harness({ context: { theme: 'light', styles: { variables: { '--color-text-primary': '#111' } } } })
  await h.handshake()
  const root = h.doc.documentElement
  assert.equal(root.dataset.theme, 'light')
  const change = (params) => h.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params })
  change({ theme: 'dark', styles: { variables: { '--color-text-primary': '#f0f0f0', '--ink': '#000' } } })
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(root.style.colorScheme, 'dark')
  assert.equal(h.doc.props.get('--color-text-primary'), '#f0f0f0')
  assert.ok(!h.doc.props.has('--ink'))
  change({ theme: 'light' })
  assert.equal(root.dataset.theme, 'light')
  assert.ok(!h.doc.props.has('--color-text-primary'), 'stale dark-theme variables are cleared')
  change({ theme: 'sepia' })
  assert.equal(root.dataset.theme, 'light')
})

test('ResizeObserver reports debounced size-changed with height clamped to [360, 900]', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const h = harness()
    await h.handshake()
    const observer = observers.at(-1)
    assert.ok(observer.targets.includes(h.doc.documentElement))
    const sizes = () => h.sent.filter((m) => m.method === 'ui/notifications/size-changed').map((m) => m.params)
    const root = h.doc.documentElement
    for (const [height, expected] of [[120, 360], [2400, 900], [640, 640]]) {
      root.scrollHeight = height
      observer.cb([])
      observer.cb([])
      assert.equal(sizes().length, [120, 2400, 640].indexOf(height), 'debounced')
      mock.timers.tick(100)
      assert.deepEqual(sizes().at(-1), { width: 720, height: expected })
    }
    // Same size again: no duplicate notification.
    observer.cb([])
    mock.timers.tick(100)
    assert.equal(sizes().length, 3)
  } finally {
    mock.timers.reset()
  }
})

test('ui/open-link only for a loopback URL; ui/message sends the chat text', async () => {
  assert.equal(loopbackUrl('http://127.0.0.1:3100/?project=a'), 'http://127.0.0.1:3100/?project=a')
  for (const bad of ['https://127.0.0.1:3100/', 'http://localhost:3100/', 'http://evil.example/', 'http://127.0.0.1:3100@evil.example/', 'http://u:p@127.0.0.1:3100/', 'javascript:alert(1)', 'http://127.0.0.1:0/', 'http://127.0.0.1:99999/', 42])
    assert.equal(loopbackUrl(bad), undefined, String(bad))

  const h = harness()
  await h.handshake()
  assert.equal(h.transport.capabilities.canOpenInBrowser, false)
  bind(h, { snapshot: snapshot(1) }, { url: 'https://evil.example/' })
  assert.equal(h.transport.capabilities.canOpenInBrowser, false)
  h.transport.openInBrowser()
  assert.ok(!h.sent.some((m) => m.method === 'ui/open-link'))
  assert.equal(h.transport.apiOrigin(), undefined)

  const g = harness()
  await g.handshake()
  bind(g)
  assert.equal(g.transport.capabilities.canOpenInBrowser, true)
  g.transport.openInBrowser()
  const open = g.sent.find((m) => m.method === 'ui/open-link')
  assert.deepEqual(open.params, { url: 'http://127.0.0.1:3100/?project=proj-a' })
  assert.equal(typeof open.id, 'number')

  const sending = g.transport.sendMessage('  请看这个步骤  ')
  const message = g.sent.find((m) => m.method === 'ui/message')
  assert.deepEqual(message.params, { role: 'user', content: [{ type: 'text', text: '请看这个步骤' }] })
  g.reply(message.id, {})
  await sending
  const refused = g.transport.sendMessage('again')
  g.reply(g.sent.at(-1).id, { isError: true })
  await assert.rejects(refused)
  await g.transport.sendMessage('   ')
  assert.equal(g.sent.filter((m) => m.method === 'ui/message').length, 2)
})

test('polling every 5000ms emits snapshot only when (instance_id, stream_id, seq) advances; pauses when hidden', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let seq = 3
    let instance = 'i1'
    const h = harness({ tools: () => ok(snapshot(seq, { instance_id: instance })) })
    await h.handshake()
    bind(h)
    const frames = []
    let disconnected = 0
    const off = h.transport.subscribe('proj-a', (f) => frames.push(f), () => disconnected++)
    await flush()
    assert.deepEqual(frames.map((f) => [f.type, f.seq]), [['snapshot', 3]], 'known snapshot replayed once')
    assert.equal(h.calls().length, 0)

    const tick = async () => {
      mock.timers.tick(5000)
      await flush()
      await h.serve()
    }
    await tick()
    assert.equal(h.calls('glasspipe_app_read').length, 1)
    assert.deepEqual(h.calls()[0].params.arguments, { project_id: 'proj-a', op: 'boards' })
    assert.equal(frames.length, 1, 'same seq: no frame')
    seq = 4
    await tick()
    assert.deepEqual(frames.map((f) => f.seq), [3, 4])
    seq = 2
    await tick()
    assert.equal(frames.length, 2, 'older seq: no frame')
    instance = 'i2'
    await tick()
    assert.equal(frames.length, 3, 'new instance: frame')
    assert.equal(frames.at(-1).instance_id, 'i2')

    // Hidden: no polling at all.
    h.doc.visibilityState = 'hidden'
    h.doc.fire('visibilitychange')
    const count = h.calls().length
    mock.timers.tick(60000)
    await flush()
    assert.equal(h.calls().length, count)
    // Visible again: refresh immediately, then resume the 5s cadence.
    h.doc.visibilityState = 'visible'
    h.doc.fire('visibilitychange')
    await flush()
    assert.equal(h.calls().length, count + 1)
    await h.serve()
    await tick()
    assert.equal(h.calls().length, count + 2)

    // A successful write triggers an immediate refresh.
    const write = h.transport.request('/api/projects/rescan?project_id=proj-a', { method: 'POST' })
    await flush()
    seq = 9
    await h.serve((name) => (name === 'glasspipe_app_mutate' ? ok({ seq: 9 }) : ok(snapshot(seq, { instance_id: instance }))))
    await write
    await flush()
    const reads = h.calls('glasspipe_app_read')
    assert.equal(reads.length, count + 3, 'refresh read right after the write')
    await h.serve()
    assert.equal(frames.at(-1).seq, 9)

    // A failing poll reports a disconnect to the session, which then reconnects.
    await (async () => {
      mock.timers.tick(5000)
      await flush()
      await h.serve(() => ({ isError: true, structuredContent: { ok: false, status: 503, error: { code: 'DAEMON_DRAINING', error: 'x' } } }))
    })()
    assert.equal(disconnected, 1)
    off()
    const after = h.calls().length
    mock.timers.tick(20000)
    await flush()
    assert.equal(h.calls().length, after, 'no polling without subscribers')
  } finally {
    mock.timers.reset()
  }
})

const failure = (status = 503, code = 'PROJECT_OFFLINE') => ({
  isError: true,
  structuredContent: { ok: false, status, error: { error: 'offline', code, project_id: 'proj-a', retryable: false } },
})
/** Run `fn` with mocked setTimeout/setInterval; always restores real timers. */
async function withClock(fn) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  try {
    await fn()
  } finally {
    mock.timers.reset()
  }
}
const advance = async (ms) => {
  mock.timers.tick(ms)
  await flush()
}

test('P1-1: a dropped boards reply times out, reports a disconnect and polling recovers', () =>
  withClock(async () => {
    const h = harness({ options: { rpcTimeoutMs: 1000 } })
    await h.handshake()
    bind(h)
    let disconnected = 0
    h.transport.subscribe('proj-a', () => {}, () => disconnected++)
    await flush()
    await advance(5000)
    assert.equal(h.calls().length, 1, 'first poll sent')
    const lost = h.calls()[0].id
    await advance(1000)
    assert.equal(disconnected, 1, 'the timeout counts as a lost connection')
    // The session resubscribes; polling is not stuck behind the dropped call.
    const frames = []
    h.transport.subscribe('proj-a', (f) => frames.push(f), () => disconnected++)
    await flush()
    assert.equal(h.calls().length, 2, 'resubscribe reads again at once')
    // The late reply to the dropped call is ignored and changes nothing.
    h.reply(lost, ok(snapshot(99)))
    await flush()
    assert.equal(frames.length, 0)
    await h.serve(() => ok(snapshot(4)))
    assert.deepEqual(frames.map((f) => f.seq), [4])
    await advance(5000)
    assert.equal(h.calls().length, 3, 'cadence resumes')
  }))

test('P1-1: every request settles on timeout; late replies are ignored; writes are never resent', () =>
  withClock(async () => {
    const h = harness({ options: { rpcTimeoutMs: 1000 } })
    await h.handshake()
    bind(h)
    await h.transport.request('/api/boards?project_id=proj-a') // cache
    const read = h.transport.request('/api/file?path=a.ts&project_id=proj-a')
    const readChecked = assert.rejects(read, (e) => e instanceof ApiError && e.code === 'TIMEOUT' && e.retryable === true)
    const write = h.transport.request('/api/requests/R?project_id=proj-a', { method: 'DELETE' })
    const writeChecked = assert.rejects(
      write,
      (e) => e instanceof ApiError && e.status === 0 && e.code === 'TIMEOUT' && e.retryable === false && e.message === '未收到确认，请核对最新状态；未自动重试',
    )
    const chat = h.transport.sendMessage('hi')
    const chatChecked = assert.rejects(chat, (e) => e.name === 'TimeoutError')
    await flush()
    const [fileCall, writeCall] = h.calls()
    const chatCall = h.sent.find((m) => m.method === 'ui/message')
    await advance(999)
    assert.equal(h.calls('glasspipe_app_mutate').length, 1)
    await advance(1)
    await Promise.all([readChecked, writeChecked, chatChecked])
    for (const m of [fileCall, writeCall, chatCall]) h.reply(m.id, ok({ late: true }))
    await flush()
    assert.equal(h.calls('glasspipe_app_mutate').length, 1, 'the write is not resent')

    // Initialization that never answers ends in an error state, not a spinner.
    const g = harness({ options: { rpcTimeoutMs: 1000 } })
    const states = []
    g.transport.subscribeHostState((s) => states.push(s.status))
    await advance(1000)
    assert.equal(states.at(-1), 'error')
    g.reply(g.sent[0].id, { hostContext: { theme: 'dark' } })
    await flush()
    assert.ok(!g.sent.some((m) => m.method === 'ui/notifications/initialized'), 'late init reply ignored')
  }))

test('P1-1: abort, rebind and teardown clear timers and listeners; nothing fires afterwards', () =>
  withClock(async () => {
    const h = harness({ options: { rpcTimeoutMs: 1000 } })
    await h.handshake()
    bind(h)
    const controller = new AbortController()
    const signal = controller.signal
    let listeners = 0
    const add = signal.addEventListener.bind(signal)
    const remove = signal.removeEventListener.bind(signal)
    signal.addEventListener = (...a) => (listeners++, add(...a))
    signal.removeEventListener = (...a) => (listeners--, remove(...a))
    const aborted = h.transport.request('/api/search?q=x&project_id=proj-a', { signal })
    const abortedChecked = assert.rejects(aborted, (e) => e.name === 'AbortError')
    await flush()
    controller.abort()
    await abortedChecked
    assert.equal(listeners, 0, 'abort listener removed')
    // Replied: listener removed too.
    const c2 = new AbortController()
    let l2 = 0
    const a2 = c2.signal.addEventListener.bind(c2.signal), r2 = c2.signal.removeEventListener.bind(c2.signal)
    c2.signal.addEventListener = (...a) => (l2++, a2(...a))
    c2.signal.removeEventListener = (...a) => (l2--, r2(...a))
    const answered = h.transport.request('/api/search?q=y&project_id=proj-a', { signal: c2.signal })
    await flush()
    h.reply(h.calls().at(-1).id, ok({ hits: [] }))
    await answered
    assert.equal(l2, 0)

    // Rebinding to another project cancels the old project's calls.
    const stale = h.transport.request('/api/search?q=z&project_id=proj-a')
    const staleChecked = assert.rejects(stale, (e) => e.name === 'AbortError')
    await flush()
    bind(h, { snapshot: snapshot(1, { project_id: 'proj-b' }), project_id: 'proj-b' }, { project_id: 'proj-b' })
    await staleChecked
    // Teardown settles what is left; the timeout firing later does nothing.
    const left = h.transport.request('/api/activity?project_id=proj-b')
    const leftChecked = assert.rejects(left, (e) => e.name === 'AbortError')
    await flush()
    h.deliver({ jsonrpc: '2.0', id: 'td', method: 'ui/resource-teardown' })
    await leftChecked
    const sent = h.sent.length
    await advance(60000)
    assert.equal(h.sent.length, sent)
  }))

test('P1-2: after a failure, resubscribing waits for a fresh read and confirms even at the same seq', () =>
  withClock(async () => {
    const h = harness()
    await h.handshake()
    bind(h) // _meta snapshot seq 3
    const frames = []
    let disconnected = 0
    const subscribe = () => h.transport.subscribe('proj-a', (f) => frames.push(f.seq), () => disconnected++)
    subscribe()
    await flush()
    assert.deepEqual(frames, [3], 'first hydration from _meta confirms at once')
    // Three failed rounds: the old snapshot is never replayed as a recovery.
    for (let round = 1; round <= 3; round++) {
      if (round === 1) await advance(5000)
      await h.serve(() => failure())
      assert.equal(disconnected, round)
      subscribe()
      await flush()
      assert.deepEqual(frames, [3], `round ${round}: no stale confirmation`)
    }
    // Recovery at the very same seq still emits one confirmation frame.
    await h.serve(() => ok(snapshot(3)))
    assert.deepEqual(frames, [3, 3])
    // ...and only once: a later poll at the same seq stays quiet.
    await advance(5000)
    await h.serve(() => ok(snapshot(3)))
    assert.deepEqual(frames, [3, 3])
  }))

test('P1-2: with the real session, PROJECT_OFFLINE is shown instead of a false "connected"', () =>
  withClock(async () => {
    const h = harness()
    await h.handshake()
    bind(h)
    const views = []
    const session = createSession('proj-a', h.transport, (v) => views.push(v))
    const stop = session.start(() => {})
    await flush()
    assert.equal(views.at(-1).connection, 'connected')
    assert.equal(views.at(-1).snapshot.seq, 3)
    // First poll fails: the session goes to reconnecting.
    await advance(5000)
    await h.serve(() => failure())
    assert.equal(views.at(-1).connection, 'reconnecting')
    // Backoff elapses: it resubscribes and re-reads; no stale frame may claim recovery.
    await advance(1000)
    assert.notEqual(views.at(-1).connection, 'connected', 'old cache is not a recovery')
    await h.serve(() => failure())
    const last = views.at(-1)
    assert.equal(last.routeError?.code, 'PROJECT_OFFLINE', 'the real error reaches the page')
    assert.equal(last.connection, 'disconnected')
    stop()

    // Same flow, but the host recovers at the same seq: the session reconnects.
    const g = harness()
    await g.handshake()
    bind(g)
    const seen = []
    const stop2 = createSession('proj-a', g.transport, (v) => seen.push(v)).start(() => {})
    await flush()
    await advance(5000)
    await g.serve(() => failure(503, 'DAEMON_DRAINING'))
    assert.equal(seen.at(-1).connection, 'reconnecting')
    await advance(1000)
    await g.serve(() => ok(snapshot(3)))
    assert.equal(seen.at(-1).connection, 'connected')
    assert.equal(seen.at(-1).routeError, undefined)
    stop2()
  }))

test('P2-1: hidden → visible → hidden during a read sends no extra read', () =>
  withClock(async () => {
    const h = harness()
    await h.handshake()
    bind(h)
    h.transport.subscribe('proj-a', () => {}, () => {})
    await flush()
    await advance(5000)
    assert.equal(h.calls().length, 1, 'poll in flight')
    const flip = (v) => {
      h.doc.visibilityState = v
      h.doc.fire('visibilitychange')
    }
    flip('hidden')
    flip('visible')
    flip('hidden')
    await flush()
    assert.equal(h.calls().length, 1, 'the visible flash joined the read in flight')
    await h.serve(() => ok(snapshot(4)))
    await advance(60000)
    assert.equal(h.calls().length, 1, 'nothing while hidden')
    flip('visible')
    await flush()
    assert.equal(h.calls().length, 2, 'exactly one refresh on return')
  }))

test('P2-1: rescan then the session hydrate share one boards read', () =>
  withClock(async () => {
    const h = harness()
    await h.handshake()
    bind(h)
    const views = []
    const session = createSession('proj-a', h.transport, (v) => views.push(v))
    const stop = session.start(() => {})
    await flush()
    const rescan = session.actions.rescanProject()
    await flush()
    // The host answers the write with a newer seq than the page has.
    await h.serve(() => ok({ project_id: 'proj-a', seq: 9 }))
    await flush()
    await h.serve(() => ok(snapshot(9)))
    await rescan
    await flush()
    const ops = h.calls().map((m) => m.params.arguments.op)
    assert.deepEqual(ops, ['rescan', 'boards'], 'one fresh read after the write, not two')
    assert.equal(views.at(-1).snapshot.seq, 9)
    stop()
  }))

test('P2-1: a boards read started before a write is not reused after it', () =>
  withClock(async () => {
    const h = harness()
    await h.handshake()
    bind(h)
    await h.transport.request('/api/boards?project_id=proj-a') // cache
    const before = h.transport.request('/api/boards?project_id=proj-a')
    await flush()
    const write = h.transport.request('/api/requests/R?project_id=proj-a', { method: 'DELETE' })
    await flush()
    h.reply(h.calls().find((m) => m.params.name === 'glasspipe_app_mutate').id, ok({ deleted: true }))
    await write
    const after = h.transport.request('/api/boards?project_id=proj-a')
    await flush()
    assert.equal(h.calls('glasspipe_app_read').length, 2, 'a new read for callers after the write')
    await h.serve((_, args) => ok(snapshot(args.op === 'boards' ? 5 : 0)))
    await Promise.all([before, after])
  }))

test('P2-2: initialFocus opens a node on the view root when board_id is missing, never guesses elsewhere', () => {
  const boards = {
    live: { board_id: 'live', title: 'L', nodes: [{ id: 'api' }, { id: 'web' }], edges: [] },
    child: { board_id: 'child', title: 'C', nodes: [{ id: 'deep' }], edges: [] },
  }
  const root = boards.live
  assert.deepEqual(initialFocus(boards, root, { view: 'architecture', node_id: 'api' }), { board: 'live', node: 'api' })
  assert.equal(initialFocus(boards, root, { view: 'architecture', node_id: 'deep' }), undefined, 'not on the root: no guess')
  assert.equal(initialFocus(boards, root, { view: 'architecture' }), undefined, 'view alone is handled by the initial view')
  assert.deepEqual(initialFocus(boards, root, { board_id: 'child', node_id: 'deep' }), { board: 'child', node: 'deep' })
  assert.deepEqual(initialFocus(boards, root, { board_id: 'child', node_id: 'nope' }), { board: 'child', node: undefined })
  assert.equal(initialFocus(boards, root, { board_id: 'missing', node_id: 'api' }), undefined)
  assert.equal(initialFocus(boards, root, { view: 'runs', node_id: 'api' }), undefined)
  assert.equal(initialFocus(boards, undefined, { node_id: 'api' }), undefined)
  assert.equal(initialFocus(boards, root, undefined), undefined)
})

test('P1-1: the default RPC timeout is finite', () => {
  assert.equal(RPC_TIMEOUT_MS, 15000)
})

test('ui/resource-teardown stops polling, cancels pending calls and removes listeners', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const h = harness({ tools: () => ok(snapshot(3)) })
    await h.handshake()
    bind(h)
    h.transport.subscribe('proj-a', () => {}, () => {})
    await h.transport.request('/api/boards?project_id=proj-a').catch(() => {})
    const hanging = h.transport.request('/api/search?q=slow&project_id=proj-a')
    await flush()
    assert.equal(h.listeners.size, 1)
    assert.equal(h.doc.listeners('visibilitychange').length, 1)
    const observer = observers.at(-1)
    h.deliver({ jsonrpc: '2.0', id: 77, method: 'ui/resource-teardown', params: {} })
    const ack = h.sent.find((m) => m.id === 77)
    assert.deepEqual({ ...ack, _origin: undefined }, { jsonrpc: '2.0', id: 77, result: {}, _origin: undefined })
    await assert.rejects(hanging, (e) => e.name === 'AbortError')
    assert.equal(h.listeners.size, 0)
    assert.equal(h.doc.listeners('visibilitychange').length, 0)
    assert.equal(observer.disconnected, true)
    const count = h.sent.length
    mock.timers.tick(60000)
    await flush()
    assert.equal(h.sent.length, count, 'nothing is sent after teardown')
    await assert.rejects(h.transport.request('/api/boards?project_id=proj-a'), (e) => e.code === 'HOST_NOT_READY')
  } finally {
    mock.timers.reset()
  }
})

test('unknown host requests get a JSON-RPC method-not-found error; ping is answered', async () => {
  const h = harness()
  h.deliver({ jsonrpc: '2.0', id: 'x1', method: 'ui/unknown' })
  h.deliver({ jsonrpc: '2.0', id: 'x2', method: 'ping' })
  assert.deepEqual(h.sent.find((m) => m.id === 'x1').error.code, -32601)
  assert.deepEqual(h.sent.find((m) => m.id === 'x2').result, {})
})

test('toolEnvelope prefers structuredContent and falls back to content[0].text JSON', () => {
  assert.deepEqual(toolEnvelope({ structuredContent: { ok: true }, content: [{ type: 'text', text: '{"ok":false}' }] }), { ok: true })
  assert.deepEqual(toolEnvelope({ content: [{ type: 'text', text: '{"ok":false}' }] }), { ok: false })
  assert.equal(toolEnvelope({ content: [{ type: 'text', text: 'plain' }] }), undefined)
  assert.equal(toolEnvelope(null), undefined)
})

test('the guest never calls fetch, WebSocket or history (runtime and source)', () => {
  assert.deepEqual(forbidden, [])
  const src = readFileSync(join(web, 'src/mcpApp.ts'), 'utf8')
  for (const word of ['fetch(', 'new WebSocket', 'pushState', 'replaceState', 'location.', 'localStorage', 'eval('])
    assert.ok(!src.includes(word), word)
  const transport = readFileSync(join(web, 'src/transport.ts'), 'utf8')
  assert.match(transport, /__GLASSPIPE_HOST__\?\.mode === 'mcp-app'\) return createMcpAppTransport\(\)/)
  // The mcp-app page never routes through the browser's history-backed project URL.
  const app = readFileSync(join(web, 'src/App.tsx'), 'utf8')
  assert.match(app, /if \(!defaultTransport\.capabilities\.canSwitchProject\)/)
  assert.match(app, /const actions = useBoards\(id, ide \? ignoreDefault : replaceProjectUrl, transport\)/)
})

test('chat text for "发回对话" names the step, error and request with 0 banned words', () => {
  const s = snapshot(1)
  const board = s.boards.journey
  const text = chatMessage(s, board, board.nodes[0], { code: 'E1', message: '密码错误' }, { id: 'R-1', scope_label: '只改这条', instruction: '改提示文案' })
  assert.match(text, /「J › Step」/)
  assert.match(text, /node_id: n1/)
  assert.match(text, /报错：E1 密码错误/)
  assert.match(text, /待办 R-1/)
  assert.match(text, /project_id: "proj-a"/)
  for (const word of BANNED) assert.ok(!text.includes(word), word)
})

test('web/src has 0 occurrences of the 7 banned terms', () => {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      return statSync(p).isDirectory() ? walk(p) : [p]
    })
  const files = walk(join(web, 'src'))
  assert.ok(files.some((f) => f.endsWith('mcpApp.ts')))
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const word of BANNED) assert.ok(!text.includes(word), `${word} in ${file}`)
  }
})
