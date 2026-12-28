// §9.1: the five whitelisted sidebar writes and everything the host must refuse.
import test from 'node:test'
import assert from 'node:assert/strict'
import { load, mockHost, startDaemon, tempDir, waitFor, sleep } from './helpers.mjs'

const { Bridge, parseMessage, mutatePath, MAX_MUTATE_BODY, loopbackOrigin } = load('bridge')

function setup(daemon, project_id = 'proj a/ü') {
  const mock = mockHost()
  const bridge = new Bridge(mock.host)
  const bind = (id = project_id) =>
    bridge.bind({
      project_id: id,
      project_name: id,
      folder_name: 'folder',
      folder: tempDir('gp-mutate-'),
      port: daemon.port,
      url: `http://127.0.0.1:${daemon.port}/?project=${encodeURIComponent(id)}`,
    })
  const replies = () => mock.posts.filter((m) => m.type === 'reply')
  const reply = (id) => waitFor(() => replies().find((r) => r.id === id), { label: `reply ${id}` })
  return { mock, bridge, bind, replies, reply }
}

const request = {
  board_id: 'journey',
  node_id: 'login',
  error_case_index: 0,
  scope_label: '只改这条 E401 提示',
  target_message: '密码错误',
  instruction: '把提示改成“账号或密码不正确”',
}

test('all five whitelisted mutations reach loopback with the bound project_id injected', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply, mock } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  assert.equal(mock.posts.at(-1).origin, `http://127.0.0.1:${daemon.port}`)
  const cases = [
    { op: 'createRequest', body: request, method: 'POST', path: '/api/requests', status: 201 },
    { op: 'updateRequest', args: { request_id: 'R-7' }, body: { state: 'done', expected_revision: 3 }, method: 'PATCH', path: '/api/requests/R-7' },
    { op: 'updateRequest', args: { request_id: 'R 8/ü' }, body: { state: 'open', instruction: '补充：保留旧文案' }, method: 'PATCH', path: `/api/requests/${encodeURIComponent('R 8/ü')}` },
    { op: 'deleteRequest', args: { request_id: 'R-7' }, method: 'DELETE', path: '/api/requests/R-7' },
    { op: 'rescan', method: 'POST', path: '/api/projects/rescan' },
    { op: 'deleteRun', args: { run_id: 'run/1 ?x' }, method: 'DELETE', path: `/api/runs/${encodeURIComponent('run/1 ?x')}` },
  ]
  for (const [i, c] of cases.entries()) {
    const id = `m${i}`
    const message = { type: 'mutate', id, generation: g, op: c.op }
    if (c.args) message.args = c.args
    if (c.body) message.body = c.body
    bridge.handle(message)
    const r = await reply(id)
    assert.equal(r.ok, true, `${c.op}: ${JSON.stringify(r)}`)
    assert.equal(r.project_id, 'proj a/ü')
    const seen = daemon.requests.at(-1)
    assert.equal(seen.method, c.method, c.op)
    assert.equal(seen.url.split('?')[0], c.path, c.op)
    assert.deepEqual(seen.query.getAll('project_id'), ['proj a/ü'], c.op)
    assert.deepEqual([...seen.query.keys()], ['project_id'], `${c.op}: nothing else on the URL`)
    assert.equal(seen.headers.origin, undefined, c.op)
    assert.equal(seen.headers.host, `127.0.0.1:${daemon.port}`)
    if (c.body) {
      assert.equal(seen.headers['content-type'], 'application/json', c.op)
      assert.deepEqual(JSON.parse(seen.body), c.body, c.op)
      assert.ok(!('project_id' in JSON.parse(seen.body)))
    } else {
      assert.equal(seen.body, '', `${c.op} sends no body`)
      assert.equal(seen.headers['content-type'], undefined, c.op)
    }
  }
  assert.equal(daemon.requests.length, cases.length)
})

test('409 REQUEST_REVISION_CONFLICT from the daemon is passed through unchanged', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon)
  bind()
  bridge.handle({
    type: 'mutate',
    id: 'stale',
    generation: bridge.currentGeneration,
    op: 'updateRequest',
    args: { request_id: 'R-1' },
    body: { state: 'done', expected_revision: 1 },
  })
  const r = await reply('stale')
  assert.deepEqual([r.ok, r.status, r.error.code, r.error.retryable], [false, 409, 'REQUEST_REVISION_CONFLICT', false])
  assert.equal(daemon.requests.length, 1, 'no retry')
})

test('write network errors are never retryable (and reads still are)', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  daemon.setWriteMode('drop')
  bridge.handle({ type: 'mutate', id: 'w', generation: g, op: 'createRequest', body: request })
  const w = await reply('w')
  assert.deepEqual([w.ok, w.status, w.error.code, w.error.retryable], [false, 0, 'NETWORK_ERROR', false])
  assert.match(w.error.error, /不会自动重试/)
  assert.equal(daemon.requests.filter((r) => r.method === 'POST').length, 1, 'sent exactly once')
  // Daemon gone entirely.
  const port = daemon.port
  await daemon.close()
  const down = setup({ port })
  down.bind()
  down.bridge.handle({ type: 'mutate', id: 'x', generation: down.bridge.currentGeneration, op: 'rescan' })
  down.bridge.handle({ type: 'read', id: 'y', generation: down.bridge.currentGeneration, op: 'boards' })
  const x = await down.reply('x')
  const y = await down.reply('y')
  assert.deepEqual([x.error.code, x.error.retryable], ['NETWORK_ERROR', false])
  assert.deepEqual([y.error.code, y.error.retryable], ['NETWORK_ERROR', true])
})

test('cross-project response to a write is refused with 409 PROJECT_MISMATCH', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon)
  bind()
  daemon.setMismatch(true)
  bridge.handle({ type: 'mutate', id: 'f', generation: bridge.currentGeneration, op: 'deleteRun', args: { run_id: 'r1' } })
  const r = await reply('f')
  assert.deepEqual([r.ok, r.status, r.error.code, r.error.retryable], [false, 409, 'PROJECT_MISMATCH', false])
})

test('P1-1: non-2xx replies are mapped by project: foreign → 409 PROJECT_MISMATCH, own or none → passed through', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon, 'proj-a')
  bind()
  const g = bridge.currentGeneration
  const cases = [
    // Another project's error body: never shown as if it were about our project.
    [{ status: 409, body: { error: 'revision changed', code: 'REQUEST_REVISION_CONFLICT', project_id: 'proj-b' } }, [409, 'PROJECT_MISMATCH', false]],
    [{ status: 404, body: { error: 'unknown', code: 'PROJECT_UNKNOWN', project_id: 'proj-b', retryable: true } }, [409, 'PROJECT_MISMATCH', false]],
    [{ status: 503, body: { error: 'offline', code: 'PROJECT_OFFLINE', project_id: 'proj-b' } }, [409, 'PROJECT_MISMATCH', false]],
    // Our own project's conflict passes through untouched.
    [{ status: 409, body: { error: 'revision changed', code: 'REQUEST_REVISION_CONFLICT', project_id: 'proj-a' } }, [409, 'REQUEST_REVISION_CONFLICT', undefined]],
    // Plain service errors may omit project_id (server/src/server.ts) and pass through.
    [{ status: 503, body: { error: 'draining', code: 'DAEMON_DRAINING', retryable: true } }, [503, 'DAEMON_DRAINING', true]],
    [{ status: 400, body: { error: 'bad', code: 'INVALID_INPUT' } }, [400, 'INVALID_INPUT', undefined]],
  ]
  for (const [i, [response, [status, code, retryable]]] of cases.entries()) {
    daemon.setWriteError(response)
    const before = daemon.requests.length
    bridge.handle({ type: 'mutate', id: `e${i}`, generation: g, op: 'updateRequest', args: { request_id: 'R-1' }, body: { state: 'done', expected_revision: 3 } })
    const r = await reply(`e${i}`)
    assert.deepEqual([r.ok, r.status, r.error.code, r.error.retryable], [false, status, code, retryable], JSON.stringify(response))
    assert.equal(r.project_id, 'proj-a')
    await sleep(20)
    assert.equal(daemon.requests.length, before + 1, `${code}: sent once, never retried`)
  }
  daemon.setWriteError(undefined)
  // Reads follow the same rule: another project's error body is a mismatch, not its error.
  daemon.setMismatch(false)
  bridge.handle({ type: 'read', id: 'r404', generation: g, op: 'file', args: { path: 'missing.ts' } })
  const own = await reply('r404')
  assert.deepEqual([own.status, own.error.code], [404, 'NOT_FOUND'])
})

test('P2-1: createRequest and updateRequest without a body are refused with zero requests', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, reply } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  bridge.handle({ type: 'mutate', id: 'c', generation: g, op: 'createRequest' })
  bridge.handle({ type: 'mutate', id: 'u', generation: g, op: 'updateRequest', args: { request_id: 'R-1' } })
  for (const id of ['c', 'u']) {
    const r = await reply(id)
    assert.deepEqual([r.ok, r.status, r.error.code], [false, 400, 'INVALID_INPUT'], id)
  }
  assert.equal(parseMessage({ type: 'mutate', id: 'x', generation: 1, op: 'createRequest' }).reason, 'createRequest needs a body')
  assert.equal(parseMessage({ type: 'mutate', id: 'x', generation: 1, op: 'updateRequest', args: { request_id: 'R' } }).reason, 'updateRequest needs a body')
  // Ops that take no body still accept its absence.
  for (const m of [
    { op: 'rescan' },
    { op: 'deleteRun', args: { run_id: 'r' } },
    { op: 'deleteRequest', args: { request_id: 'R' } },
  ])
    assert.equal(parseMessage({ type: 'mutate', id: 'x', generation: 1, ...m }).type, 'mutate', m.op)
  await sleep(40)
  assert.equal(daemon.requests.length, 0)
})

test('switching generation drops the reply to an in-flight write and aborts it', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, replies } = setup(daemon)
  bind('proj-a')
  const g1 = bridge.currentGeneration
  daemon.setWriteMode('hold')
  bridge.handle({ type: 'mutate', id: 'old', generation: g1, op: 'createRequest', body: request })
  const held = await waitFor(() => daemon.requests.find((r) => r.method === 'POST'))
  assert.equal(bridge.openResources.requests, 1)
  bind('proj-b')
  await waitFor(() => bridge.openResources.requests === 0, { label: 'in-flight write released' })
  // The old HTTP request must be torn down for real, not just forgotten by the bridge.
  await waitFor(() => held.closed === true, { label: 'old write connection aborted' })
  daemon.release()
  await sleep(60)
  assert.equal(replies().filter((r) => r.id === 'old').length, 0, 'stale write reply dropped')
  // A write tagged with the old generation is not sent at all.
  daemon.setWriteMode('ok')
  const before = daemon.requests.length
  bridge.handle({ type: 'mutate', id: 'late', generation: g1, op: 'rescan' })
  await sleep(60)
  assert.equal(daemon.requests.length, before)
  assert.equal(replies().filter((r) => r.id === 'late').length, 0)
  assert.ok(held)
})

test('refused mutations: unknown ops, extra fields, project_id smuggling, URLs, bad bodies — zero requests', async (t) => {
  const daemon = await startDaemon()
  t.after(() => daemon.close())
  const { bridge, bind, replies, mock } = setup(daemon)
  bind()
  const g = bridge.currentGeneration
  const big = 'x'.repeat(MAX_MUTATE_BODY)
  const bad = [
    ['unknown op', { op: 'switchProject', body: { project_dir: '/etc' } }],
    ['resolve op', { op: 'resolve' }],
    ['raw request op', { op: 'request' }],
    ['prototype op', { op: '__proto__' }],
    ['toString op', { op: 'toString' }],
    ['startRun op', { op: 'startRun', body: { harness: 'x' } }],
    ['extra top-level url', { op: 'rescan', url: 'http://evil.example/' }],
    ['extra top-level method', { op: 'rescan', method: 'GET' }],
    ['extra top-level path', { op: 'deleteRun', args: { run_id: 'r' }, path: '/api/projects/resolve' }],
    ['extra top-level project_id', { op: 'rescan', project_id: 'proj-b' }],
    ['project_id in args', { op: 'deleteRun', args: { run_id: 'r', project_id: 'proj-b' } }],
    ['project_id in body', { op: 'createRequest', body: { ...request, project_id: 'proj-b' } }],
    ['project_id in update body', { op: 'updateRequest', args: { request_id: 'R' }, body: { state: 'done', project_id: 'x' } }],
    ['unknown body field', { op: 'createRequest', body: { ...request, claimed_by: 'me' } }],
    ['unknown update field', { op: 'updateRequest', args: { request_id: 'R' }, body: { result_summary: 'x' } }],
    ['body on rescan', { op: 'rescan', body: {} }],
    ['body on deleteRun', { op: 'deleteRun', args: { run_id: 'r' }, body: {} }],
    ['body on deleteRequest', { op: 'deleteRequest', args: { request_id: 'R' }, body: {} }],
    ['args on rescan', { op: 'rescan', args: { run_id: 'r' } }],
    ['missing request_id', { op: 'updateRequest', body: { state: 'done' } }],
    ['empty run_id', { op: 'deleteRun', args: { run_id: '' } }],
    ['numeric run_id', { op: 'deleteRun', args: { run_id: 7 } }],
    ['control char id', { op: 'deleteRun', args: { run_id: 'r\n1' } }],
    ['array body', { op: 'createRequest', body: [request] }],
    ['string body', { op: 'createRequest', body: JSON.stringify(request) }],
    ['oversized body', { op: 'createRequest', body: { ...request, instruction: big } }],
    ['args not object', { op: 'deleteRun', args: 'r1' }],
  ]
  for (const [i, [label, fields]] of bad.entries())
    bridge.handle({ type: 'mutate', id: `b${i}`, generation: g, ...fields })
  for (const [i] of bad.entries()) {
    const r = await waitFor(() => replies().find((x) => x.id === `b${i}`), { label: bad[i][0] })
    assert.deepEqual([r.ok, r.status, r.error.code], [false, 400, 'INVALID_INPUT'], bad[i][0])
  }
  // Malformed envelopes without a usable id are dropped silently (nothing to reply to).
  for (const m of [
    { type: 'mutate', generation: g, op: 'rescan' },
    { type: 'mutate', id: 'x'.repeat(65), generation: g, op: 'rescan' },
    { type: 'mutate', id: 'n', op: 'rescan' },
  ])
    bridge.handle(m)
  await sleep(80)
  assert.equal(daemon.requests.length, 0, 'zero daemon requests')
  assert.ok(mock.calls.warn.length >= bad.length)
})

test('body size limit is exact: 64 KB passes, one byte more is refused', () => {
  const pad = (n) => {
    const base = { ...request, instruction: '' }
    const overhead = Buffer.byteLength(JSON.stringify(base), 'utf8')
    return { ...request, instruction: 'a'.repeat(n - overhead) }
  }
  const at = parseMessage({ type: 'mutate', id: 'a', generation: 1, op: 'createRequest', body: pad(MAX_MUTATE_BODY) })
  assert.equal(at.type, 'mutate')
  assert.equal(Buffer.byteLength(at.body, 'utf8'), MAX_MUTATE_BODY)
  const over = parseMessage({ type: 'mutate', id: 'a', generation: 1, op: 'createRequest', body: pad(MAX_MUTATE_BODY + 1) })
  assert.equal(over.reason, 'body too large')
  // Multi-byte text counts in UTF-8 bytes, not characters.
  const wide = parseMessage({ type: 'mutate', id: 'a', generation: 1, op: 'createRequest', body: { ...request, instruction: '中'.repeat(22000) } })
  assert.equal(wide.reason, 'body too large')
})

test('mutatePath and loopbackOrigin only build fixed loopback targets', () => {
  assert.deepEqual(mutatePath('rescan', {}, 'p&q'), { method: 'POST', path: '/api/projects/rescan?project_id=p%26q' })
  assert.deepEqual(mutatePath('updateRequest', { request_id: '../projects/resolve' }, 'p'), {
    method: 'PATCH',
    path: '/api/requests/..%2Fprojects%2Fresolve?project_id=p',
  })
  assert.equal(loopbackOrigin(3100), 'http://127.0.0.1:3100')
  for (const p of [0, 65536, 1.5, NaN, '3100']) assert.throws(() => loopbackOrigin(p))
})
