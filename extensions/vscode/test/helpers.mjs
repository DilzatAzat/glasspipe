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
  let writeMode = 'ok'
  let writeError
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const entry = { method: req.method, url: req.url, path: url.pathname, query: url.searchParams, headers: req.headers, closed: false, body: '' }
    requests.push(entry)
    res.on('close', () => (entry.closed = true))
    const project = url.searchParams.get('project_id')
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/health') return send(200, { ok: true, service: 'glasspipe', state: 'ready' })
    if (req.method !== 'GET') {
      req.setEncoding('utf8')
      req.on('data', (c) => (entry.body += c))
      req.on('end', () => {
        if (!project) return send(400, { error: 'project required', code: 'PROJECT_REQUIRED' })
        if (writeMode === 'drop') return req.socket.destroy()
        if (writeMode === 'hold') return void holds.add(res)
        // Fixed error reply: { status, body } where body may name any project or none.
        if (writeError) return send(writeError.status, writeError.body)
        let parsed
        try {
          parsed = entry.body ? JSON.parse(entry.body) : undefined
        } catch {
          return send(400, { error: 'bad json', code: 'INVALID_INPUT' })
        }
        if (parsed?.expected_revision === 1)
          return send(409, { error: 'revision changed', code: 'REQUEST_REVISION_CONFLICT', project_id: project, retryable: false })
        send(req.method === 'POST' && url.pathname === '/api/requests' ? 201 : 200, {
          project_id: mismatch ? 'other-project' : project,
          method: req.method,
          route: url.pathname,
          received: parsed ?? null,
        })
      })
      return
    }
    req.on('close', () => (entry.closed = true))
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
    /** 'ok' | 'hold' (never answer) | 'drop' (destroy the socket after reading the body). */
    setWriteMode(v) {
      writeMode = v
    },
    /** Answer every write with this { status, body } until cleared with undefined. */
    setWriteError(v) {
      writeError = v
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
