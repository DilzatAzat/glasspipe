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
      "export { chatMessage } from './src/NodeInspector'",
    resolveDir: web,
    loader: 'ts',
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
const { createMcpAppTransport, hostVariables, loopbackUrl, toolEnvelope, chatMessage, ApiError } = guest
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
function harness({ context = { theme: 'light' }, tools } = {}) {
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
  const transport = createMcpAppTransport(target, parent)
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

test('tool-result without _meta falls back to glasspipe_app_read boards (content[0].text JSON)', async () => {
  const h = harness()
  await h.handshake()
  const states = []
  h.transport.subscribeHostState((s) => states.push(s))
  // Host stripped _meta and structuredContent: only the text JSON survives.
  h.toolResult({
    content: [
      { type: 'text', text: JSON.stringify({ project_id: 'proj-a', project_name: 'Alpha', url: 'http://127.0.0.1:3100/' }) },
    ],
  })
  assert.equal(states.at(-1).status, 'ready')
  assert.equal(states.at(-1).initialTarget, undefined)
  const read = h.transport.request('/api/boards?project_id=proj-a')
  await flush()
  assert.deepEqual(h.calls()[0].params, { name: 'glasspipe_app_read', arguments: { project_id: 'proj-a', op: 'boards' } })
  // Reply carries only the mirrored text envelope.
  const env = { ok: true, project_id: 'proj-a', data: snapshot(7) }
  h.reply(h.calls()[0].id, { content: [{ type: 'text', text: JSON.stringify(env) }] })
  assert.equal((await read).seq, 7)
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
