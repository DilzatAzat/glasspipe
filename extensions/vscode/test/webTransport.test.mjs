import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { load, sleep } from './helpers.mjs'

const { createVscodeTransport, hostRead, browserTransport, ApiError } = load('webTransport')

function harness() {
  const sent = []
  const listeners = []
  const target = { addEventListener: (type, fn) => type === 'message' && listeners.push(fn) }
  const transport = createVscodeTransport({ postMessage: (m) => sent.push(m) }, target)
  const deliver = (data) => listeners.forEach((fn) => fn({ data }))
  const ready = (generation = 1, project_id = 'proj-a') =>
    deliver({ type: 'state', generation, status: 'ready', project_id, project_name: 'A', folder_name: 'a' })
  return { transport, sent, deliver, ready }
}

test('browser transport keeps full browser capabilities', () => {
  assert.deepEqual(browserTransport.capabilities, {
    mode: 'browser',
    readonly: false,
    canSwitchProject: true,
    canOpenSource: false,
    canOpenInBrowser: false,
  })
})

test('IDE transport is read-write and maps API reads to whitelisted host ops', async () => {
  const { transport, sent, deliver, ready } = harness()
  assert.deepEqual(transport.capabilities, { mode: 'ide', readonly: false, canSwitchProject: false, canOpenSource: true, canOpenInBrowser: true })
  assert.deepEqual(sent[0], { type: 'ready' })
  ready(3)
  const pending = transport.request('/api/file?path=src%2Fa.ts&around_line=4&project_id=proj-a')
  const read = sent.at(-1)
  assert.deepEqual({ ...read, id: undefined }, { type: 'read', id: undefined, generation: 3, op: 'file', args: { path: 'src/a.ts', around_line: '4' } })
  deliver({ type: 'reply', id: read.id, generation: 3, project_id: 'proj-a', ok: true, data: { project_id: 'proj-a', kind: 'file' } })
  assert.equal((await pending).kind, 'file')

  const fail = transport.request('/api/runs/r%201?project_id=proj-a')
  const runRead = sent.at(-1)
  assert.deepEqual(runRead.args, { run_id: 'r 1' })
  deliver({ type: 'reply', id: runRead.id, generation: 3, ok: false, status: 404, error: { code: 'NOT_FOUND', error: 'gone' } })
  await assert.rejects(fail, (e) => e instanceof ApiError && e.code === 'NOT_FOUND' && e.status === 404)

  assert.deepEqual(hostRead('/api/boards?project_id=x'), { op: 'boards', args: {}, project: 'x' })
  for (const p of ['/api/projects', '/api/projects/resolve', '/api/projects/rescan', '/api/runs/a/spans', 'http://evil.example/api/boards', '//evil.example/api/boards', '/api/boards?project_id=a&project_id=b', '/api/file?path=a&path=b'])
    assert.equal(hostRead(p), null, p)
})

test('§9: the five sidebar writes become mutate messages with the host-bound project', async () => {
  const { transport, sent, deliver, ready } = harness()
  ready(4, 'proj-a')
  const body = { board_id: 'b', node_id: 'n', error_case_index: null, target_message: null, scope_label: 's', instruction: 'i' }
  const cases = [
    [['/api/requests?project_id=proj-a', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }], { op: 'createRequest', body }],
    [['/api/requests/R%201?project_id=proj-a', { method: 'PATCH', body: JSON.stringify({ state: 'done', expected_revision: 2 }) }], { op: 'updateRequest', args: { request_id: 'R 1' }, body: { state: 'done', expected_revision: 2 } }],
    [['/api/requests/R-2?project_id=proj-a', { method: 'DELETE' }], { op: 'deleteRequest', args: { request_id: 'R-2' } }],
    [['/api/projects/rescan?project_id=proj-a', { method: 'POST' }], { op: 'rescan' }],
    [['/api/runs/run%2F9?project_id=proj-a', { method: 'DELETE' }], { op: 'deleteRun', args: { run_id: 'run/9' } }],
  ]
  for (const [[path, init], expected] of cases) {
    const pending = transport.request(path, init)
    const msg = sent.at(-1)
    const { id, ...rest } = msg
    assert.deepEqual(rest, { type: 'mutate', generation: 4, ...expected }, path)
    assert.ok(!('project_id' in (msg.args ?? {})) && !('project_id' in (msg.body ?? {})))
    deliver({ type: 'reply', id, generation: 4, project_id: 'proj-a', ok: true, data: { project_id: 'proj-a', done: expected.op } })
    assert.equal((await pending).done, expected.op)
  }
})

test('IDE transport refuses non-whitelisted writes, project switching and foreign projects locally', async () => {
  const { transport, sent, ready } = harness()
  ready()
  const before = sent.length
  const refusals = [
    transport.request('/api/projects/resolve', { method: 'POST', body: JSON.stringify({ project_dir: '/x' }) }),
    transport.request('/api/projects/active', { method: 'POST', body: '{}' }),
    transport.request('/api/runs', { method: 'POST', body: '{}' }),
    transport.request('/api/runs/r1/spans', { method: 'POST', body: '{}' }),
    transport.request('/api/runs/r1/finish', { method: 'POST', body: '{}' }),
    transport.request('/api/runs/r1', { method: 'PATCH', body: '{}' }),
    transport.request('/api/requests', { method: 'DELETE' }),
    transport.request('/api/requests', { method: 'PUT', body: '{}' }),
    transport.request('/api/requests', { method: 'POST' }),
    transport.request('/api/requests', { method: 'POST', body: 'not json' }),
    transport.request('/api/requests', { method: 'POST', body: '[1]' }),
    transport.request('/api/projects/rescan', { method: 'POST', body: '{}' }),
    transport.request('/api/runs/r1?force=1', { method: 'DELETE' }),
    transport.request('http://evil.example/api/requests', { method: 'POST', body: '{}' }),
    transport.request('/api/projects'),
    transport.request('/api/boards', { body: 'x' }),
  ]
  for (const r of refusals) await assert.rejects(r, (e) => e instanceof ApiError && e.code === 'INVALID_INPUT' && e.retryable === false)
  await assert.rejects(transport.request('/api/boards?project_id=proj-b'), (e) => e.name === 'AbortError')
  await assert.rejects(transport.request('/api/projects/rescan?project_id=proj-b', { method: 'POST' }), (e) => e.name === 'AbortError')
  assert.equal(sent.length, before, 'nothing posted to the host')
})

test('host origin is exposed only for a ready state and only as exact loopback', () => {
  const { transport, deliver } = harness()
  assert.equal(transport.apiOrigin(), undefined)
  const state = (origin) => deliver({ type: 'state', generation: 9, status: 'ready', project_id: 'p', project_name: 'p', folder_name: 'p', origin })
  state('http://127.0.0.1:41234')
  assert.equal(transport.apiOrigin(), 'http://127.0.0.1:41234')
  for (const [g, bad] of [
    [10, 'vscode-webview://abc'],
    [11, 'http://localhost:3100'],
    [12, 'https://127.0.0.1:3100'],
    [13, 'http://127.0.0.1:3100/'],
    [14, 'http://127.0.0.1:99999'],
    [15, 'http://127.0.0.1:3100@evil.example'],
  ]) {
    deliver({ type: 'state', generation: g, status: 'ready', project_id: 'p', project_name: 'p', folder_name: 'p', origin: bad })
    assert.equal(transport.apiOrigin(), undefined, bad)
  }
  deliver({ type: 'state', generation: 20, status: 'loading', message: '' })
  assert.equal(transport.apiOrigin(), undefined)
})

test('a write in flight is rejected when the host switches generation', async () => {
  const { transport, ready } = harness()
  ready(1, 'proj-a')
  const pending = transport.request('/api/projects/rescan', { method: 'POST' })
  ready(2, 'proj-b')
  await assert.rejects(pending, (e) => e.name === 'AbortError')
})

test('stale replies and events are dropped after a generation change', async () => {
  const { transport, sent, deliver, ready } = harness()
  ready(1, 'proj-a')
  const events = []
  let lost = 0
  transport.subscribe('proj-a', (e) => events.push(e), () => lost++)
  assert.deepEqual(sent.at(-1), { type: 'subscribe', generation: 1 })
  const old = transport.request('/api/boards')
  const oldId = sent.at(-1).id
  deliver({ type: 'event', generation: 1, project_id: 'proj-a', event: { type: 'board_updated', project_id: 'proj-a' } })
  deliver({ type: 'event', generation: 1, project_id: 'proj-a', event: { type: 'board_updated', project_id: 'proj-b' } })
  ready(2, 'proj-b')
  await assert.rejects(old, (e) => e.name === 'AbortError')
  deliver({ type: 'reply', id: oldId, generation: 1, ok: true, data: { project_id: 'proj-a' } })
  deliver({ type: 'event', generation: 1, project_id: 'proj-a', event: { type: 'board_updated', project_id: 'proj-a' } })
  deliver({ type: 'disconnected', generation: 1, project_id: 'proj-a' })
  // An older state cannot roll the transport back.
  deliver({ type: 'state', generation: 1, status: 'ready', project_id: 'proj-a', project_name: 'A', folder_name: 'a' })
  deliver({ type: 'event', generation: 1, project_id: 'proj-a', event: { type: 'board_updated', project_id: 'proj-a' } })
  await sleep(5)
  assert.equal(events.length, 1)
  assert.equal(lost, 0)
})

test('abort, open source, open in browser and host controls post only whitelisted messages', async () => {
  const { transport, sent, ready } = harness()
  ready()
  const controller = new AbortController()
  const p = transport.request('/api/search?q=x', { signal: controller.signal })
  controller.abort()
  await assert.rejects(p, (e) => e.name === 'AbortError')
  transport.openSource('src/a.ts', 12.6)
  transport.openSource('src/b.ts')
  transport.openInBrowser()
  transport.selectFolder()
  transport.refreshHost()
  assert.deepEqual(sent.slice(-5), [
    { type: 'openSource', path: 'src/a.ts', line: 12 },
    { type: 'openSource', path: 'src/b.ts' },
    { type: 'openInBrowser' },
    { type: 'selectFolder' },
    { type: 'refresh' },
  ])
  const types = new Set(sent.map((m) => m.type))
  for (const t of types) assert.ok(['ready', 'read', 'subscribe', 'unsubscribe', 'openSource', 'openInBrowser', 'selectFolder', 'refresh'].includes(t), t)
})

test('IDE transport source never touches fetch, WebSocket or history', () => {
  const src = readFileSync(fileURLToPath(new URL('../../../web/src/transport.ts', import.meta.url)), 'utf8')
  const ide = src.slice(src.indexOf('export function createVscodeTransport'), src.indexOf('function detectTransport'))
  assert.ok(ide.length > 1000)
  for (const banned of ['fetch(', 'new WebSocket', 'pushState', 'replaceState', 'location.'])
    assert.ok(!ide.includes(banned), banned)
})
