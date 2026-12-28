import { createRequire } from 'node:module'
import http from 'node:http'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
export const load = (name) => require(`../test-dist/${name}.cjs`)
const { WebSocketServer } = require('ws')

export const tempDir = (prefix = 'gp-vscode-') => realpathSync(mkdtempSync(join(tmpdir(), prefix)))

export async function waitFor(check, { timeout = 3000, label = 'condition' } = {}) {
  const start = Date.now()
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Loopback stand-in for the shared daemon: echoes the project_id it was asked for,
 * records every HTTP request and WS connection, and can hold responses open.
 */
export async function startDaemon() {
  const requests = []
  const sockets = []
  const holds = new Set()
  let mismatch = false
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const entry = { method: req.method, url: req.url, path: url.pathname, query: url.searchParams, headers: req.headers, closed: false }
    requests.push(entry)
    res.on('close', () => (entry.closed = true))
    req.on('close', () => (entry.closed = true))
    const project = url.searchParams.get('project_id')
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/health') return send(200, { ok: true, service: 'glasspipe', state: 'ready' })
    if (req.method !== 'GET') return send(405, { error: 'nope', code: 'METHOD_NOT_ALLOWED' })
    if (!project) return send(400, { error: 'project required', code: 'PROJECT_REQUIRED' })
    if (url.searchParams.get('path') === 'slow' || url.searchParams.get('q') === 'slow') {
      holds.add(res)
      return
    }
    if (url.pathname === '/api/file' && url.searchParams.get('path') === 'missing.ts')
      return send(404, { error: 'Not found: missing.ts', code: 'NOT_FOUND', project_id: project })
    send(200, { project_id: mismatch ? 'other-project' : project, route: url.pathname, args: Object.fromEntries(url.searchParams) })
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/ws') return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => {
      const entry = { project: url.searchParams.get('project_id'), ws, closed: false, received: [] }
      sockets.push(entry)
      ws.on('close', () => (entry.closed = true))
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data))
        entry.received.push(msg)
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }))
      })
      ws.send(JSON.stringify({ type: 'snapshot', project_id: entry.project, boards: {}, instance_id: 'i', stream_id: 's', seq: 0 }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  return {
    port,
    requests,
    sockets,
    get listening() {
      return server.listening
    },
    setMismatch(v) {
      mismatch = v
    },
    release() {
      for (const res of holds) if (!res.writableEnded) res.end(JSON.stringify({ project_id: 'late' }))
      holds.clear()
    },
    async close() {
      for (const s of sockets) s.ws.terminate()
      for (const res of holds) res.destroy()
      wss.close()
      server.closeAllConnections?.()
      await new Promise((r) => server.close(r))
    },
  }
}

export function mockHost() {
  const posts = []
  const calls = { openSource: [], openInBrowser: [], selectFolder: 0, refresh: 0, warn: [] }
  return {
    posts,
    calls,
    host: {
      post: (m) => posts.push(JSON.parse(JSON.stringify(m))),
      openSource: (s) => calls.openSource.push(s),
      openInBrowser: (u) => calls.openInBrowser.push(u),
      selectFolder: () => calls.selectFolder++,
      refresh: () => calls.refresh++,
      warn: (m) => calls.warn.push(m),
    },
  }
}
