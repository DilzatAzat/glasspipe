import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { load, mockHost, startDaemon, tempDir, waitFor, sleep } from './helpers.mjs'

const { Bridge, parseMessage, readPath } = load('bridge')

function setup(daemon, options) {
  const folder = tempDir('gp-bridge-')
  writeFileSync(join(folder, 'app.ts'), 'one\ntwo\n')
  const mock = mockHost()
  const bridge = new Bridge(mock.host, options)
  const bind = (project_id = 'proj-a') =>
    bridge.bind({
      project_id,
      project_name: project_id,
      folder_name: 'folder',
      folder,
      port: daemon.port,
      url: `http://127.0.0.1:${daemon.port}/?project=${encodeURIComponent(project_id)}`,
    })
  const replies = () => mock.posts.filter((m) => m.type === 'reply')
  const reply = (id) => waitFor(() => replies().find((r) => r.id === id), { label: `reply ${id}` })
  return { folder, mock, bridge, bind, replies, reply }
}

test('whitelisted reads go over loopback GET with the bound project_id injected', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply, mock } = setup(daemon)
  bind('proj a/ü')
  const g = bridge.currentGeneration
  assert.deepEqual(mock.posts.at(-1), {
    type: 'state',
    generation: g,
    status: 'ready',
    project_id: 'proj a/ü',
    project_name: 'proj a/ü',
    folder_name: 'folder',
    origin: `http://127.0.0.1:${daemon.port}`,
  })
  const cases = [
    ['boards', {}, '/api/boards'],
    ['file', { path: 'src/a.ts', around_line: 12, text: 'x & y' }, '/api/file'],
    ['diff', { path: 'src/a.ts', base: 'abc123' }, '/api/diff'],
    ['search', { q: '报错 原文' }, '/api/search'],
    ['activity', {}, '/api/activity'],
    ['requests', {}, '/api/requests'],
    ['runs', {}, '/api/runs'],
    ['run', { run_id: 'run/1 ?x' }, `/api/runs/${encodeURIComponent('run/1 ?x')}`],
  ]
  for (const [op, args, path] of cases) {
    bridge.handle({ type: 'read', id: op, generation: g, op, args })
    const r = await reply(op)
    assert.equal(r.ok, true, op)
    assert.equal(r.project_id, 'proj a/ü')
    assert.equal(r.data.project_id, 'proj a/ü')
    const seen = daemon.requests.at(-1)
    assert.equal(seen.method, 'GET')
    assert.equal(seen.url.split('?')[0], path)
    assert.deepEqual(seen.query.getAll('project_id'), ['proj a/ü'])
    assert.equal(seen.headers.origin, undefined)
    assert.equal(seen.headers.host, `127.0.0.1:${daemon.port}`)
    for (const [k, v] of Object.entries(args)) if (k !== 'run_id') assert.equal(seen.query.get(k), String(v))
  }
  assert.equal(daemon.requests.length, cases.length)
})

test('daemon errors are relayed with status and code; foreign project data is refused', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  bridge.handle({ type: 'read', id: 'missing', generation: g, op: 'file', args: { path: 'missing.ts' } })
  const r = await reply('missing')
  assert.deepEqual([r.ok, r.status, r.error.code], [false, 404, 'NOT_FOUND'])
  daemon.setMismatch(true)
  bridge.handle({ type: 'read', id: 'foreign', generation: g, op: 'boards' })
  const f = await reply('foreign')
  assert.deepEqual([f.ok, f.status, f.error.code], [false, 409, 'PROJECT_MISMATCH'])
})

test('non-whitelisted ops, URLs, writes, extra fields and project switching are rejected without a request', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock, replies } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  const bad = [
    { type: 'read', id: 'a', generation: g, op: 'rescan' },
    { type: 'read', id: 'b', generation: g, op: 'projects' },
    { type: 'read', id: 'c', generation: g, op: 'resolve', args: { project_dir: '/etc' } },
    { type: 'read', id: 'd', generation: g, op: 'boards', args: { project_id: 'proj-b' } },
    { type: 'read', id: 'e', generation: g, op: 'file', args: { path: 'a', url: 'http://evil.example/' } },
    { type: 'read', id: 'f', generation: g, op: 'boards', url: 'http://127.0.0.1:1/api/projects/rescan' },
    { type: 'read', id: 'g', generation: g, op: 'boards', method: 'POST' },
    { type: 'read', id: 'h', generation: g, op: 'run', args: {} },
    { type: 'read', id: 'i', generation: g, op: 'file', args: { path: { nested: 1 } } },
    { type: 'read', id: 'j', generation: g, op: 'file', args: { path: 'a\0b' } },
    { type: 'read', id: 'k', generation: g, op: '__proto__' },
    { type: 'read', id: 'l', generation: g, op: 'toString' },
    { type: 'request', id: 'm', path: '/api/requests', method: 'POST', body: '{}' },
    { type: 'fetch', url: 'http://evil.example/' },
    { type: 'switchProject', project_id: 'proj-b' },
    { type: 'resolve', project_dir: '/tmp' },
    { type: 'openInBrowser', url: 'https://evil.example/' },
    { type: 'subscribe', generation: g, project_id: 'proj-b' },
    { type: 'saveRequest', body: {} },
    { type: 'deleteRun', id: 'r1' },
    { type: 'refresh', force: true },
    'boards',
    null,
    [],
  ]
  for (const m of bad) bridge.handle(m)
  await sleep(80)
  assert.equal(daemon.requests.length, 0)
  assert.equal(daemon.sockets.length, 0)
  assert.deepEqual(mock.calls.openInBrowser, [])
  assert.equal(mock.calls.refresh, 0)
  assert.ok(mock.calls.warn.length >= bad.length)
  // Malformed reads with an id still get a refusal so the webview does not hang.
  const refused = replies()
  assert.ok(refused.length >= 12)
  assert.ok(refused.every((r) => r.ok === false && r.status === 400))
  // project_id is never accepted from the webview, even matching the bound one.
  assert.ok('reason' in parseMessage({ type: 'read', id: 'x', generation: 1, op: 'boards', args: { project_id: 'proj-a' } }))
  assert.equal(readPath('boards', {}, 'p&q'), '/api/boards?project_id=p%26q')
})

test('control messages: openInBrowser uses the host URL, selectFolder/refresh pass through', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock } = setup(daemon)
  bridge.handle({ type: 'openInBrowser' })
  assert.deepEqual(mock.calls.openInBrowser, [])
  bind('proj-a')
  bridge.handle({ type: 'openInBrowser' })
  assert.deepEqual(mock.calls.openInBrowser, [`http://127.0.0.1:${daemon.port}/?project=proj-a`])
  bridge.handle({ type: 'selectFolder' })
  bridge.handle({ type: 'refresh' })
  assert.equal(mock.calls.selectFolder, 1)
  assert.equal(mock.calls.refresh, 1)
})

test('openSource is checked by pathGuard before reaching the editor', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock, folder } = setup(daemon)
  bind()
  bridge.handle({ type: 'openSource', path: 'app.ts', line: 2 })
  for (const path of ['../x', '/etc/passwd', '.env', '.git/config', 'node_modules/a', 'a.pem', 'missing.ts'])
    bridge.handle({ type: 'openSource', path, line: 1 })
  bridge.handle({ type: 'openSource', path: 'app.ts', line: 'x' })
  bridge.handle({ type: 'openSource', path: 'app.ts', column: 3 })
  assert.deepEqual(mock.calls.openSource, [{ file: join(folder, 'app.ts'), rel: 'app.ts', line: 2 }])
})

test('subscribe opens one loopback WS per generation and forwards only bound-project events', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock } = setup(daemon)
  bind('proj-a')
  const g = bridge.currentGeneration
  bridge.handle({ type: 'subscribe', generation: g + 7 })
  await sleep(50)
  assert.equal(daemon.sockets.length, 0, 'future generation ignored')
  bridge.handle({ type: 'subscribe', generation: g })
  const socket = await waitFor(() => daemon.sockets[0], { label: 'ws connect' })
  assert.equal(socket.project, 'proj-a')
  await waitFor(() => mock.posts.find((m) => m.type === 'event'), { label: 'snapshot event' })
  socket.ws.send(JSON.stringify({ type: 'board_updated', project_id: 'proj-b', seq: 1 }))
  socket.ws.send(JSON.stringify({ type: 'evil', project_id: 'proj-a' }))
  socket.ws.send('not json')
  socket.ws.send(JSON.stringify({ type: 'board_updated', project_id: 'proj-a', seq: 1 }))
  await waitFor(() => mock.posts.filter((m) => m.type === 'event').length === 2, { label: 'second event' })
  await sleep(30)
  const events = mock.posts.filter((m) => m.type === 'event')
  assert.deepEqual(
    events.map((e) => [e.generation, e.project_id, e.event.type, e.event.project_id]),
    [
      [g, 'proj-a', 'snapshot', 'proj-a'],
      [g, 'proj-a', 'board_updated', 'proj-a'],
    ],
  )
  // Server closes the socket: the webview hears it, tagged with this generation.
  socket.ws.close()
  const lost = await waitFor(() => mock.posts.find((m) => m.type === 'disconnected'), { label: 'disconnected' })
  assert.deepEqual(lost, { type: 'disconnected', generation: g, project_id: 'proj-a' })
  assert.equal(bridge.openResources.socket, false)
})

test('heartbeat pings keep the socket; unsubscribe closes it', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind } = setup(daemon, { heartbeatMs: 30, heartbeatTimeoutMs: 200 })
  bind()
  const g = bridge.currentGeneration
  bridge.handle({ type: 'subscribe', generation: g })
  const socket = await waitFor(() => daemon.sockets[0])
  await waitFor(() => socket.received.filter((m) => m.type === 'ping').length >= 2, { label: 'pings' })
  bridge.handle({ type: 'unsubscribe', generation: g - 1 })
  await sleep(40)
  assert.equal(socket.closed, false, 'stale unsubscribe ignored')
  bridge.handle({ type: 'unsubscribe', generation: g })
  await waitFor(() => socket.closed, { label: 'ws closed' })
})

test('switching generation drops stale replies and events and closes the old WS', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock, replies } = setup(daemon)
  bind('proj-a')
  const g1 = bridge.currentGeneration
  bridge.handle({ type: 'subscribe', generation: g1 })
  const oldSocket = await waitFor(() => daemon.sockets[0])
  bridge.handle({ type: 'read', id: 'slow', generation: g1, op: 'file', args: { path: 'slow' } })
  const slow = await waitFor(() => daemon.requests.find((r) => r.query.get('path') === 'slow'))
  assert.equal(bridge.openResources.requests, 1)

  bind('proj-b')
  const g2 = bridge.currentGeneration
  assert.ok(g2 > g1)
  await waitFor(() => oldSocket.closed, { label: 'old ws closed' })
  await waitFor(() => slow.closed, { label: 'old request aborted' })
  daemon.release()
  oldSocket.ws.readyState === 1 && oldSocket.ws.send(JSON.stringify({ type: 'board_updated', project_id: 'proj-a' }))
  await sleep(60)
  assert.equal(replies().filter((r) => r.id === 'slow').length, 0, 'no reply for the old generation')
  assert.equal(mock.posts.filter((m) => m.type === 'disconnected').length, 0, 'old socket close is silent')
  assert.deepEqual(bridge.openResources, { requests: 0, socket: false })

  // Requests tagged with the old generation are ignored after the switch.
  bridge.handle({ type: 'read', id: 'late', generation: g1, op: 'boards' })
  bridge.handle({ type: 'subscribe', generation: g1 })
  await sleep(60)
  assert.equal(daemon.requests.filter((r) => r.path === '/api/boards').length, 0)
  assert.equal(daemon.sockets.length, 1)

  bridge.handle({ type: 'read', id: 'new', generation: g2, op: 'boards' })
  bridge.handle({ type: 'subscribe', generation: g2 })
  const fresh = await waitFor(() => replies().find((r) => r.id === 'new'))
  assert.equal(fresh.data.project_id, 'proj-b')
  const newSocket = await waitFor(() => daemon.sockets[1])
  assert.equal(newSocket.project, 'proj-b')
  const states = mock.posts.filter((m) => m.type === 'state').map((s) => [s.generation, s.status, s.project_id])
  assert.deepEqual(states.slice(-2), [
    [g1, 'ready', 'proj-a'],
    [g2, 'ready', 'proj-b'],
  ])
})

test('non-ready states unbind the project and refuse reads', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock } = setup(daemon)
  bind()
  bridge.setStatus('ambiguous', 'pick one', { canSelectFolder: true })
  const g = bridge.currentGeneration
  assert.deepEqual(mock.posts.at(-1), { type: 'state', generation: g, status: 'ambiguous', message: 'pick one', canSelectFolder: true })
  bridge.handle({ type: 'read', id: 'x', generation: g, op: 'boards' })
  bridge.handle({ type: 'subscribe', generation: g })
  bridge.handle({ type: 'openSource', path: 'app.ts' })
  await sleep(50)
  assert.equal(daemon.requests.length, 0)
  assert.equal(daemon.sockets.length, 0)
  assert.equal(mock.calls.openSource.length, 0)
  // A reloaded webview gets the current state again, and its old subscription is dropped.
  bridge.handle({ type: 'ready' })
  assert.equal(mock.posts.at(-1).status, 'ambiguous')
})

test('dispose releases this window only and leaves the daemon running', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const a = setup(daemon)
  const b = setup(daemon)
  a.bind('proj-a')
  b.bind('proj-a')
  a.bridge.handle({ type: 'subscribe', generation: a.bridge.currentGeneration })
  b.bridge.handle({ type: 'subscribe', generation: b.bridge.currentGeneration })
  await waitFor(() => daemon.sockets.length === 2)
  a.bridge.handle({ type: 'read', id: 'slow', generation: a.bridge.currentGeneration, op: 'search', args: { q: 'slow' } })
  const slow = await waitFor(() => daemon.requests.find((r) => r.query.get('q') === 'slow'))
  const before = a.mock.posts.length

  a.bridge.dispose()
  await waitFor(() => daemon.sockets[0].closed && slow.closed, { label: 'window A released' })
  assert.deepEqual(a.bridge.openResources, { requests: 0, socket: false })
  assert.equal(daemon.sockets[1].closed, false, 'other window keeps its socket')
  assert.equal(daemon.listening, true, 'daemon still running')
  assert.ok(!daemon.requests.some((r) => r.method !== 'GET' || /stop|drain|shutdown/.test(r.path)))
  // No messages after dispose; later webview input is ignored.
  a.bridge.handle({ type: 'read', id: 'after', generation: 1, op: 'boards' })
  daemon.release()
  await sleep(60)
  assert.equal(a.mock.posts.length, before)

  b.bridge.handle({ type: 'read', id: 'still', generation: b.bridge.currentGeneration, op: 'boards' })
  assert.equal((await b.reply('still')).ok, true)
  b.bridge.dispose()
  await waitFor(() => daemon.sockets[1].closed)
  assert.equal(daemon.listening, true)
})

test('network failure is reported as a retryable error', async () => {
  const daemon = await startDaemon()
  const port = daemon.port
  await daemon.close()
  const { bridge, reply } = setup({ port })
  bridge.bind({ project_id: 'p', project_name: 'p', folder_name: 'f', folder: tempDir(), port, url: `http://127.0.0.1:${port}/?project=p` })
  bridge.handle({ type: 'read', id: 'down', generation: bridge.currentGeneration, op: 'boards' })
  const r = await reply('down')
  assert.deepEqual([r.ok, r.status, r.error.code, r.error.retryable], [false, 0, 'NETWORK_ERROR', true])
})

test('P1-6: a handshake that never completes times out and reports disconnected', async (t) => {
  // Accepts TCP but never answers the HTTP upgrade.
  const net = await import('node:net')
  const sockets = []
  const server = net.createServer((s) => sockets.push(s))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    for (const s of sockets) s.destroy()
    server.close()
  })
  const port = server.address().port
  const mock = mockHost()
  const bridge = new Bridge(mock.host, { initialTimeoutMs: 120, heartbeatMs: 30 })
  bridge.bind({ project_id: 'p', project_name: 'p', folder_name: 'f', folder: tempDir(), port, url: `http://127.0.0.1:${port}/?project=p` })
  const g = bridge.currentGeneration
  bridge.handle({ type: 'subscribe', generation: g })
  await waitFor(() => sockets.length === 1, { label: 'tcp connect' })
  assert.deepEqual(bridge.socketTimers, { heartbeat: true, deadline: false, initial: true })
  const lost = await waitFor(() => mock.posts.find((m) => m.type === 'disconnected'), { label: 'timeout', timeout: 2000 })
  assert.deepEqual(lost, { type: 'disconnected', generation: g, project_id: 'p' })
  assert.deepEqual(bridge.openResources, { requests: 0, socket: false })
  assert.deepEqual(bridge.socketTimers, { heartbeat: false, deadline: false, initial: false })
  bridge.dispose()
})

test('P1-6: a socket that only answers pings and never sends a snapshot times out', async (t) => {
  const { WebSocketServer } = (await import('node:module')).createRequire(import.meta.url)('ws')
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise((r) => wss.once('listening', r))
  const received = []
  let closed = false
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      const m = JSON.parse(String(d))
      received.push(m.type)
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }))
    })
    ws.on('close', () => (closed = true))
    // Frames for another project or without boards do not count as a baseline.
    ws.send(JSON.stringify({ type: 'snapshot', project_id: 'other', boards: {} }))
    ws.send(JSON.stringify({ type: 'snapshot', project_id: 'p' }))
  })
  t.after(() => wss.close())
  const port = wss.address().port
  const mock = mockHost()
  const bridge = new Bridge(mock.host, { initialTimeoutMs: 250, heartbeatMs: 30, heartbeatTimeoutMs: 1000 })
  bridge.bind({ project_id: 'p', project_name: 'p', folder_name: 'f', folder: tempDir(), port, url: `http://127.0.0.1:${port}/?project=p` })
  const g = bridge.currentGeneration
  bridge.handle({ type: 'subscribe', generation: g })
  await waitFor(() => received.filter((x) => x === 'ping').length >= 3, { label: 'pings answered' })
  const lost = await waitFor(() => mock.posts.find((m) => m.type === 'disconnected'), { label: 'initial timeout', timeout: 2000 })
  assert.equal(lost.generation, g)
  await waitFor(() => closed, { label: 'socket closed' })
  bridge.dispose()
})

test('P1-6 / P2-3: first snapshot clears the initial timer; heartbeat keeps one deadline at a time', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, mock } = setup(daemon, { initialTimeoutMs: 150, heartbeatMs: 20, heartbeatTimeoutMs: 400 })
  bind()
  bridge.handle({ type: 'subscribe', generation: bridge.currentGeneration })
  const socket = await waitFor(() => daemon.sockets[0])
  await waitFor(() => mock.posts.find((m) => m.type === 'event'), { label: 'snapshot' })
  assert.equal(bridge.socketTimers.initial, false)
  // Well past the initial timeout with many ping/pong rounds: still connected, no timer build-up.
  await waitFor(() => socket.received.filter((m) => m.type === 'ping').length >= 15, { label: 'pings' })
  await sleep(200)
  assert.equal(mock.posts.filter((m) => m.type === 'disconnected').length, 0)
  const timers = bridge.socketTimers
  assert.equal(timers.heartbeat, true)
  assert.equal(timers.initial, false)
  assert.equal(Object.keys(timers).length, 3, 'fixed timer fields only')
  bridge.handle({ type: 'unsubscribe', generation: bridge.currentGeneration })
  assert.deepEqual(bridge.socketTimers, { heartbeat: false, deadline: false, initial: false })
})
