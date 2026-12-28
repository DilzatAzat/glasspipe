// Web board session (web/src/useBoards.ts createSession) under VS Code 1.85 conditions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { load, sleep, waitFor } from './helpers.mjs'

// Minimal DOM globals the session touches.
const listeners = new Map()
globalThis.window = {
  setTimeout: (...a) => setTimeout(...a),
  clearTimeout: (t) => clearTimeout(t),
  setInterval: (...a) => setInterval(...a),
  addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
  removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
  location: { origin: 'vscode-webview://abc', search: '' },
}
let onLine = true
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => ({ onLine }) })
globalThis.DOMException ??= class extends Error {}

const nativeAny = AbortSignal.any
function withoutNativeAny(fn) {
  return async () => {
    // Chromium 114 (VS Code 1.85) has no AbortSignal.any.
    delete AbortSignal.any
    try {
      await fn()
    } finally {
      AbortSignal.any = nativeAny
    }
  }
}

const { mergeSignals } = load('webAbort')
const { createSession } = load('webSession')
const { createVscodeTransport, browserTransport } = load('webTransport')

function ideHarness() {
  const sent = []
  const handlers = []
  const target = { addEventListener: (type, fn) => type === 'message' && handlers.push(fn) }
  const transport = createVscodeTransport({ postMessage: (m) => sent.push(m) }, target)
  const deliver = (data) => handlers.forEach((fn) => fn({ data }))
  deliver({ type: 'state', generation: 1, status: 'ready', project_id: 'p', project_name: 'p', folder_name: 'p' })
  // Echo host: answer every read with the bound project, send one snapshot per subscribe.
  const answer = (m) => {
    if (m.type === 'read')
      deliver({ type: 'reply', id: m.id, generation: 1, project_id: 'p', ok: true, data: { project_id: 'p', boards: {}, op: m.op } })
    if (m.type === 'subscribe')
      deliver({ type: 'event', generation: 1, project_id: 'p', event: { type: 'snapshot', project_id: 'p', boards: {}, instance_id: 'i', stream_id: 's', seq: 0 } })
  }
  return { transport, sent, deliver, answer }
}

test('mergeSignals fallback: either signal aborts the merged one, and release removes listeners', withoutNativeAny(() => {
  assert.equal(typeof AbortSignal.any, 'undefined')
  const a = new AbortController(),
    b = new AbortController()
  const m1 = mergeSignals(a.signal, b.signal, undefined)
  a.abort('first')
  assert.equal(m1.signal.aborted, true)
  assert.equal(m1.signal.reason, 'first')
  const c = new AbortController(),
    d = new AbortController()
  const m2 = mergeSignals(c.signal, d.signal, undefined)
  d.abort('second')
  assert.equal(m2.signal.aborted, true)
  assert.equal(m2.signal.reason, 'second')
  // Already-aborted input.
  const e = new AbortController()
  e.abort('early')
  const m3 = mergeSignals(e.signal, new AbortController().signal, undefined)
  assert.equal(m3.signal.aborted, true)
  assert.equal(m3.signal.reason, 'early')
  // Released before either aborts: later aborts no longer reach it.
  const f = new AbortController(),
    g = new AbortController()
  const m4 = mergeSignals(f.signal, g.signal, undefined)
  m4.release()
  f.abort()
  g.abort()
  assert.equal(m4.signal.aborted, false)
}))

test('mergeSignals uses native AbortSignal.any when present', () => {
  let called = 0
  const fake = (signals) => (called++, signals[0])
  const a = new AbortController().signal
  assert.equal(mergeSignals(a, new AbortController().signal, fake).signal, a)
  assert.equal(called, 1)
})

test('P0-1: without AbortSignal.any, IDE reads with a caller signal succeed', withoutNativeAny(async () => {
  const h = ideHarness()
  const session = createSession('p', h.transport, () => {})
  session.start(() => {})
  await sleep(0)
  const read = session.actions.projectRequest('/api/file?path=src%2Fa.ts&around_line=3', { signal: new AbortController().signal })
  const msg = h.sent.filter((m) => m.type === 'read').at(-1)
  assert.equal(msg.op, 'file')
  h.answer(msg)
  const data = await read
  assert.equal(data.op, 'file')
  const search = session.actions.projectRequest('/api/search?q=x', { signal: new AbortController().signal })
  h.answer(h.sent.filter((m) => m.type === 'read').at(-1))
  assert.equal((await search).op, 'search')
}))

test('P0-1: without AbortSignal.any, the caller signal and the session lifetime both cancel', withoutNativeAny(async () => {
  const h = ideHarness()
  const session = createSession('p', h.transport, () => {})
  const stop = session.start(() => {})
  await sleep(0)
  const caller = new AbortController()
  const byCaller = session.actions.projectRequest('/api/diff?path=a', { signal: caller.signal })
  caller.abort()
  await assert.rejects(byCaller, (e) => e.name === 'AbortError')
  const byLifetime = session.actions.projectRequest('/api/diff?path=a', { signal: new AbortController().signal })
  stop()
  await assert.rejects(byLifetime, (e) => e.name === 'AbortError')
}))

test('P1-4: IDE session subscribes while navigator.onLine is false and ignores online/offline events', async () => {
  onLine = false
  listeners.clear()
  try {
    const h = ideHarness()
    const states = []
    const session = createSession('p', h.transport, (v) => states.push(v.connection))
    const stop = session.start(() => {})
    await sleep(0)
    assert.ok(h.sent.some((m) => m.type === 'subscribe'), 'subscribed despite offline browser')
    assert.equal(listeners.get('online')?.length ?? 0, 0)
    assert.equal(listeners.get('offline')?.length ?? 0, 0)
    // The host answers: the session reaches connected.
    for (const m of h.sent) h.answer(m)
    await waitFor(() => states.includes('connected'), { label: 'connected' })
    // Host reports the socket lost: reconnect with backoff, still not gated by onLine.
    const before = h.sent.filter((m) => m.type === 'subscribe').length
    h.deliver({ type: 'disconnected', generation: 1, project_id: 'p' })
    assert.equal(states.at(-1), 'reconnecting')
    await waitFor(() => h.sent.filter((m) => m.type === 'subscribe').length > before, { label: 'resubscribe', timeout: 2500 })
    stop()
  } finally {
    onLine = true
  }
})

test('P1-4: browser session still gates on navigator.onLine and listens for online/offline', async () => {
  onLine = false
  listeners.clear()
  try {
    const transport = { ...browserTransport, request: () => new Promise(() => {}), subscribe: () => assert.fail('must not subscribe offline') }
    const states = []
    const session = createSession('p', transport, (v) => states.push(v.connection))
    const stop = session.start(() => {})
    await sleep(0)
    assert.equal(states.at(-1), 'disconnected')
    assert.equal(listeners.get('online')?.length, 1)
    assert.equal(listeners.get('offline')?.length, 1)
    stop()
    assert.equal(listeners.get('online')?.length, 0)
  } finally {
    onLine = true
  }
})
