import http from 'node:http'
import WebSocket from 'ws'
import { guardSource, PathRejected, type GuardedSource } from './pathGuard'

/**
 * Webview ↔ extension bridge (docs/CONTRACT.md §7.4.2, §9).
 *
 * The webview can ask for a fixed set of GET reads and exactly five writes (§9.1:
 * createRequest, updateRequest, deleteRequest, rescan, deleteRun). The host injects
 * the project it bound itself, tags everything with a generation, drops stale replies
 * and events, and never retries a write whose outcome is unknown. Disposing releases
 * this window's sockets and requests only; the shared daemon is never stopped from here.
 */

export type HostReadOp = 'boards' | 'file' | 'diff' | 'search' | 'activity' | 'requests' | 'runs' | 'run'
export type HostMutateOp = 'createRequest' | 'updateRequest' | 'deleteRequest' | 'rescan' | 'deleteRun'

export interface ApiErrorBody {
  error: string
  code: string
  project_id?: string
  retryable?: boolean
}

export interface BridgeBinding {
  project_id: string
  project_name: string
  folder_name: string
  /** Canonical realpath of the bound folder. */
  folder: string
  port: number
  /** Verified loopback URL from the CLI. */
  url: string
}

/** Origin the sidebar may show in copyable HTTP/MCP snippets. Built from the port, never from input. */
export const loopbackOrigin = (port: number) => {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid port')
  return `http://127.0.0.1:${port}`
}

export type HostStatus = 'loading' | 'empty' | 'ambiguous' | 'untrusted' | 'unsupported' | 'error'

export interface BridgeHost {
  post(message: unknown): void
  openSource(source: GuardedSource): void | Promise<void>
  openInBrowser(url: string): void | Promise<void>
  selectFolder(): void | Promise<void>
  refresh(): void | Promise<void>
  /** Shown when the webview asks for something the host refused (optional). */
  warn?(message: string): void
}

export interface BridgeOptions {
  host?: string
  requestTimeoutMs?: number
  maxResponseBytes?: number
  maxPending?: number
  heartbeatMs?: number
  heartbeatTimeoutMs?: number
  /** Time allowed for the handshake plus the first snapshot frame. */
  initialTimeoutMs?: number
}

type SocketEntry = {
  generation: number
  ws: WebSocket
  /** Ping interval; one per socket. */
  heartbeat?: NodeJS.Timeout
  /** Pending pong deadline; replaced on every ping. */
  deadline?: NodeJS.Timeout
  /** Handshake + first snapshot deadline; cleared once a snapshot for the bound project arrives. */
  initial?: NodeJS.Timeout
}

const OPS: Record<HostReadOp, { path: (args: Record<string, string>) => string; args: readonly string[] }> = {
  boards: { path: () => '/api/boards', args: [] },
  file: { path: () => '/api/file', args: ['path', 'around_line', 'context', 'text', 'symbol'] },
  diff: { path: () => '/api/diff', args: ['path', 'base'] },
  search: { path: () => '/api/search', args: ['q', 'limit'] },
  activity: { path: () => '/api/activity', args: [] },
  requests: { path: () => '/api/requests', args: [] },
  runs: { path: () => '/api/runs', args: [] },
  run: { path: (a) => `/api/runs/${encodeURIComponent(a.run_id)}`, args: ['run_id'] },
}
const REQUIRED: Partial<Record<HostReadOp, string[]>> = { run: ['run_id'] }

type MutateSpec = {
  method: 'POST' | 'PATCH' | 'DELETE'
  path: (args: Record<string, string>) => string
  args: readonly string[]
  /** Allowed body fields; null means the op takes no body. */
  body: readonly string[] | null
  /** The op needs a JSON object body; omitting it is refused before anything is sent. */
  requiresBody?: boolean
}
/** §9: the only writes the sidebar may ask for. */
const MUTATIONS: Record<HostMutateOp, MutateSpec> = {
  createRequest: {
    method: 'POST',
    path: () => '/api/requests',
    args: [],
    body: ['board_id', 'node_id', 'error_case_index', 'scope_label', 'target_message', 'instruction'],
    requiresBody: true,
  },
  updateRequest: {
    method: 'PATCH',
    path: (a) => `/api/requests/${encodeURIComponent(a.request_id)}`,
    args: ['request_id'],
    body: ['state', 'instruction', 'expected_revision'],
    requiresBody: true,
  },
  deleteRequest: {
    method: 'DELETE',
    path: (a) => `/api/requests/${encodeURIComponent(a.request_id)}`,
    args: ['request_id'],
    body: null,
  },
  rescan: { method: 'POST', path: () => '/api/projects/rescan', args: [], body: null },
  deleteRun: {
    method: 'DELETE',
    path: (a) => `/api/runs/${encodeURIComponent(a.run_id)}`,
    args: ['run_id'],
    body: null,
  },
}
export const MAX_MUTATE_BODY = 64 * 1024
const MAX_PATH_ID = 512
const EVENT_TYPES = new Set(['snapshot', 'board_updated', 'activity_updated', 'requests_updated', 'runs_updated'])
const MAX_ID = 64
const MAX_ARG = 8192

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isGeneration = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const hasOnly = (m: Record<string, unknown>, keys: string[]) => Object.keys(m).every((k) => keys.includes(k))

type Read = { id: string; generation: number; op: HostReadOp; args: Record<string, string> }
type Mutate = {
  id: string
  generation: number
  op: HostMutateOp
  args: Record<string, string>
  /** Serialized JSON body, already size-checked. */
  body?: string
}
type Inbound =
  | { type: 'ready' }
  | ({ type: 'read' } & Read)
  | ({ type: 'mutate' } & Mutate)
  | { type: 'subscribe' | 'unsubscribe'; generation: number }
  | { type: 'openSource'; path: string; line?: number }
  | { type: 'openInBrowser' | 'selectFolder' | 'refresh' }

export type Rejection = { reason: string; id?: string; generation?: number }

/** Parses one webview message against the whitelist. Returns a Rejection for anything else. */
export function parseMessage(raw: unknown): Inbound | Rejection {
  if (!isObject(raw) || typeof raw.type !== 'string') return { reason: 'malformed' }
  const m = raw
  switch (m.type) {
    case 'ready':
    case 'openInBrowser':
    case 'selectFolder':
    case 'refresh':
      // openInBrowser must not carry a URL: the host opens its own verified address.
      return hasOnly(m, ['type']) ? { type: m.type } : { reason: `unexpected fields on ${m.type}` }
    case 'subscribe':
    case 'unsubscribe':
      if (!hasOnly(m, ['type', 'generation']) || !isGeneration(m.generation))
        return { reason: `malformed ${m.type}` }
      return { type: m.type, generation: m.generation }
    case 'openSource': {
      if (!hasOnly(m, ['type', 'path', 'line']) || typeof m.path !== 'string' || m.path.length > 4096)
        return { reason: 'malformed openSource' }
      if (m.line !== undefined && (typeof m.line !== 'number' || !Number.isFinite(m.line)))
        return { reason: 'malformed openSource' }
      return { type: 'openSource', path: m.path, line: m.line as number | undefined }
    }
    case 'read': {
      const id = typeof m.id === 'string' && m.id.length > 0 && m.id.length <= MAX_ID ? m.id : undefined
      const generation = isGeneration(m.generation) ? m.generation : undefined
      const reject = (reason: string): Rejection => ({ reason, id, generation })
      if (!id || generation === undefined || !hasOnly(m, ['type', 'id', 'generation', 'op', 'args']))
        return reject('malformed read')
      if (typeof m.op !== 'string' || !Object.hasOwn(OPS, m.op)) return reject(`op not allowed: ${String(m.op)}`)
      const op = m.op as HostReadOp
      if (m.args !== undefined && !isObject(m.args)) return reject('malformed args')
      const args: Record<string, string> = {}
      for (const [key, value] of Object.entries((m.args as Record<string, unknown>) ?? {})) {
        if (key === 'project_id') return reject('project_id is injected by the host')
        if (!OPS[op].args.includes(key)) return reject(`argument not allowed: ${key}`)
        if (typeof value === 'number' && Number.isFinite(value)) args[key] = String(value)
        else if (typeof value === 'string' && value.length <= MAX_ARG && !value.includes('\0')) args[key] = value
        else return reject(`malformed argument: ${key}`)
      }
      for (const key of REQUIRED[op] ?? []) if (!args[key]) return reject(`missing argument: ${key}`)
      return { type: 'read', id, generation, op, args }
    }
    case 'mutate': {
      const id = typeof m.id === 'string' && m.id.length > 0 && m.id.length <= MAX_ID ? m.id : undefined
      const generation = isGeneration(m.generation) ? m.generation : undefined
      const reject = (reason: string): Rejection => ({ reason, id, generation })
      if (!id || generation === undefined || !hasOnly(m, ['type', 'id', 'generation', 'op', 'args', 'body']))
        return reject('malformed mutate')
      if (typeof m.op !== 'string' || !Object.hasOwn(MUTATIONS, m.op))
        return reject(`mutation not allowed: ${String(m.op)}`)
      const op = m.op as HostMutateOp
      const spec = MUTATIONS[op]
      if (m.args !== undefined && !isObject(m.args)) return reject('malformed args')
      const args: Record<string, string> = {}
      for (const [key, value] of Object.entries((m.args as Record<string, unknown>) ?? {})) {
        if (key === 'project_id') return reject('project_id is injected by the host')
        if (!spec.args.includes(key)) return reject(`argument not allowed: ${key}`)
        if (typeof value !== 'string' || !value || value.length > MAX_PATH_ID || /[\x00-\x1f\x7f]/.test(value))
          return reject(`malformed argument: ${key}`)
        args[key] = value
      }
      for (const key of spec.args) if (!args[key]) return reject(`missing argument: ${key}`)
      if (m.body === undefined) {
        if (spec.requiresBody) return reject(`${op} needs a body`)
        return { type: 'mutate', id, generation, op, args }
      }
      if (spec.body === null) return reject(`${op} takes no body`)
      if (!isObject(m.body)) return reject('malformed body')
      for (const key of Object.keys(m.body)) {
        if (key === 'project_id') return reject('project_id is injected by the host')
        if (!spec.body.includes(key)) return reject(`body field not allowed: ${key}`)
      }
      let body: string
      try {
        body = JSON.stringify(m.body)
      } catch {
        return reject('malformed body')
      }
      if (Buffer.byteLength(body, 'utf8') > MAX_MUTATE_BODY) return reject('body too large')
      return { type: 'mutate', id, generation, op, args, body }
    }
    default:
      return { reason: `message type not allowed: ${m.type}` }
  }
}

/** Loopback method and path for a whitelisted write, with the bound project injected. */
export function mutatePath(op: HostMutateOp, args: Record<string, string>, projectId: string) {
  const spec = MUTATIONS[op]
  return { method: spec.method, path: `${spec.path(args)}?${new URLSearchParams({ project_id: projectId })}` }
}

/** Loopback path for a whitelisted read, with the bound project injected. */
export function readPath(op: HostReadOp, args: Record<string, string>, projectId: string) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(args)) if (key !== 'run_id') query.set(key, value)
  query.set('project_id', projectId)
  return `${OPS[op].path(args)}?${query}`
}

const errorBody = (code: string, error: string, extra: Partial<ApiErrorBody> = {}): ApiErrorBody => ({
  error,
  code,
  ...extra,
})

export class Bridge {
  private generation = 0
  private binding: BridgeBinding | undefined
  private lastState: Record<string, unknown> | undefined
  private readonly inflight = new Map<string, { generation: number; request: http.ClientRequest }>()
  private socket: SocketEntry | undefined
  private disposed = false
  private readonly opts: Required<BridgeOptions>

  constructor(
    private readonly host: BridgeHost,
    options: BridgeOptions = {},
  ) {
    this.opts = {
      host: '127.0.0.1',
      requestTimeoutMs: 15_000,
      maxResponseBytes: 32 * 1024 * 1024,
      maxPending: 64,
      heartbeatMs: 15_000,
      heartbeatTimeoutMs: 8_000,
      initialTimeoutMs: 10_000,
      ...options,
    }
  }

  get currentGeneration() {
    return this.generation
  }
  get bound() {
    return this.binding
  }
  /** Open HTTP requests and sockets held for this window (tests and diagnostics). */
  get openResources() {
    return { requests: this.inflight.size, socket: !!this.socket }
  }
  /** Live timers held for the socket (tests and diagnostics). */
  get socketTimers() {
    const e = this.socket
    return { heartbeat: !!e?.heartbeat, deadline: !!e?.deadline, initial: !!e?.initial }
  }

  /** Binds a verified project. Releases everything held for the previous generation. */
  bind(binding: BridgeBinding) {
    if (this.disposed) return
    this.advance()
    this.binding = binding
    this.publish({
      type: 'state',
      generation: this.generation,
      status: 'ready',
      project_id: binding.project_id,
      project_name: binding.project_name,
      folder_name: binding.folder_name,
      origin: loopbackOrigin(binding.port),
    })
  }

  /** Any non-ready state unbinds the project. */
  setStatus(status: HostStatus, message: string, extra: { canSelectFolder?: boolean; canRetry?: boolean } = {}) {
    if (this.disposed) return
    this.advance()
    this.binding = undefined
    const state: Record<string, unknown> = { type: 'state', generation: this.generation, status, message }
    if (extra.canSelectFolder) state.canSelectFolder = true
    if (extra.canRetry) state.canRetry = true
    this.publish(state)
  }

  handle(raw: unknown) {
    if (this.disposed) return
    const message = parseMessage(raw)
    if ('reason' in message) return this.refuse(message)
    switch (message.type) {
      case 'ready':
        // The webview reloaded: whatever it subscribed to before is gone.
        this.release()
        if (this.lastState) this.host.post({ ...this.lastState, generation: this.generation })
        return
      case 'read':
        return this.read(message)
      case 'mutate':
        return this.mutate(message)
      case 'subscribe':
        return this.subscribe(message.generation)
      case 'unsubscribe':
        if (this.socket && message.generation === this.socket.generation) this.closeSocket()
        return
      case 'openSource':
        return this.openSource(message.path, message.line)
      case 'openInBrowser':
        if (this.binding) void this.host.openInBrowser(this.binding.url)
        return
      case 'selectFolder':
        void this.host.selectFolder()
        return
      case 'refresh':
        void this.host.refresh()
        return
    }
  }

  /** Releases this window's requests and socket. Never touches the daemon itself. */
  dispose() {
    if (this.disposed) return
    this.release()
    this.disposed = true
    this.binding = undefined
  }

  private advance() {
    this.release()
    this.generation++
  }

  private release() {
    for (const { request } of this.inflight.values()) request.destroy()
    this.inflight.clear()
    this.closeSocket()
  }

  private publish(state: Record<string, unknown>) {
    this.lastState = state
    this.host.post(state)
  }

  private refuse(rejection: Rejection) {
    this.host.warn?.(`已拒绝侧边栏请求：${rejection.reason}`)
    if (rejection.id && rejection.generation === this.generation)
      this.host.post({
        type: 'reply',
        id: rejection.id,
        generation: rejection.generation,
        ok: false,
        status: 400,
        error: errorBody('INVALID_INPUT', '侧边栏只能访问当前项目的固定操作。'),
      })
  }

  private reply(call: { id: string; generation: number }, body: Record<string, unknown>) {
    // Drop replies for an older generation: the webview has moved on.
    if (this.disposed || call.generation !== this.generation || !this.binding) return
    this.host.post({ type: 'reply', id: call.id, generation: call.generation, project_id: this.binding.project_id, ...body })
  }

  private read(read: Read) {
    const binding = this.binding
    if (!binding || read.generation !== this.generation) return
    this.send(read, binding, { method: 'GET', path: readPath(read.op, read.args, binding.project_id), write: false })
  }

  private mutate(call: Mutate) {
    const binding = this.binding
    if (!binding || call.generation !== this.generation) return
    const { method, path } = mutatePath(call.op, call.args, binding.project_id)
    this.send(call, binding, { method, path, body: call.body, write: true })
  }

  /**
   * One loopback request for the bound project. Writes are never retryable: if the outcome is
   * unknown the user decides, after looking at the latest state.
   */
  private send(
    call: { id: string; generation: number },
    binding: BridgeBinding,
    req: { method: string; path: string; body?: string; write: boolean },
  ) {
    if (this.inflight.has(call.id))
      return this.reply(call, { ok: false, status: 400, error: errorBody('INVALID_INPUT', '重复的请求编号。') })
    if (this.inflight.size >= this.opts.maxPending)
      return this.reply(call, {
        ok: false,
        status: 429,
        // Rejected before sending, so even a write can be retried safely.
        error: errorBody('HOST_BUSY', '请求过多，请稍后重试。', { retryable: true }),
      })
    const retryable = !req.write
    const authority = `${this.opts.host}:${binding.port}`
    const headers: Record<string, string> = { Host: authority, Accept: 'application/json' }
    if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = String(Buffer.byteLength(req.body, 'utf8'))
    }
    const request = http.request({
      host: this.opts.host,
      port: binding.port,
      path: req.path,
      method: req.method,
      // No Origin header: the daemon treats it as a local client (§7.1.2).
      headers,
      timeout: this.opts.requestTimeoutMs,
      agent: false,
    })
    const generation = call.generation
    this.inflight.set(call.id, { generation, request })
    let settled = false
    const done = (body: Record<string, unknown>) => {
      if (settled) return
      settled = true
      if (this.inflight.get(call.id)?.request === request) this.inflight.delete(call.id)
      this.reply(call, body)
    }
    const networkError = (error: string) =>
      done({
        ok: false,
        status: 0,
        error: errorBody('NETWORK_ERROR', req.write ? `${error}写入结果未知，请刷新后核对，不会自动重试。` : error, {
          retryable,
        }),
      })
    request.on('timeout', () => request.destroy(new Error('timeout')))
    request.on('error', () => networkError('无法连接项目服务，请检查连接。'))
    request.on('response', (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > this.opts.maxResponseBytes) {
          response.destroy()
          request.destroy()
          done({
            ok: false,
            status: 502,
            error: errorBody('INTERNAL', '项目服务返回内容过大。', req.write ? { retryable: false } : {}),
          })
          return
        }
        chunks.push(chunk)
      })
      response.on('error', () => networkError('项目服务连接中断。'))
      response.on('end', () => {
        let data: unknown
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          data = undefined
        }
        const status = response.statusCode ?? 0
        const mismatch = () =>
          done({
            ok: false,
            status: 409,
            error: errorBody('PROJECT_MISMATCH', '项目不匹配。', req.write ? { retryable: false } : {}),
          })
        // Any reply that names another project, success or error, is not about our project (§9.1).
        if (isObject(data) && typeof data.project_id === 'string' && data.project_id !== binding.project_id)
          return mismatch()
        if (status < 200 || status >= 300) {
          const body = isObject(data) && typeof data.code === 'string' && typeof data.error === 'string'
          return done({
            ok: false,
            status,
            // The daemon knows the outcome of its own errors (e.g. 409 revision conflict): pass them through.
            error: body
              ? (data as unknown as ApiErrorBody)
              : errorBody('HTTP_ERROR', `请求失败 (${status})`, req.write ? { retryable: false } : {}),
          })
        }
        // Every project route echoes project_id on success; plain errors may omit it.
        if (!isObject(data) || data.project_id !== binding.project_id) return mismatch()
        done({ ok: true, data })
      })
    })
    request.end(req.body)
  }

  private subscribe(generation: number) {
    const binding = this.binding
    if (!binding || generation !== this.generation) return
    this.closeSocket()
    const url = `ws://${this.opts.host}:${binding.port}/ws?project_id=${encodeURIComponent(binding.project_id)}`
    const ws = new WebSocket(url, { headers: { Host: `${this.opts.host}:${binding.port}` }, perMessageDeflate: false })
    const entry: SocketEntry = { generation, ws }
    this.socket = entry
    const lost = () => {
      if (this.socket !== entry) return
      this.closeSocket()
      if (generation === this.generation && !this.disposed)
        this.host.post({ type: 'disconnected', generation, project_id: binding.project_id })
    }
    // A socket stuck in CONNECTING, or one that only answers pings, never delivers a baseline.
    entry.initial = setTimeout(lost, this.opts.initialTimeoutMs)
    entry.heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ type: 'ping' }))
      clearTimeout(entry.deadline)
      entry.deadline = setTimeout(lost, this.opts.heartbeatTimeoutMs)
    }, this.opts.heartbeatMs)
    ws.on('message', (data) => {
      if (this.socket !== entry || generation !== this.generation) return
      let frame: unknown
      try {
        frame = JSON.parse(String(data))
      } catch {
        return
      }
      if (!isObject(frame)) return
      if (frame.type === 'pong') {
        clearTimeout(entry.deadline)
        entry.deadline = undefined
        return
      }
      if (typeof frame.type !== 'string' || !EVENT_TYPES.has(frame.type)) return
      if (frame.project_id !== binding.project_id) return
      if (entry.initial && frame.type === 'snapshot' && isObject(frame.boards)) {
        clearTimeout(entry.initial)
        entry.initial = undefined
      }
      this.host.post({ type: 'event', generation, project_id: binding.project_id, event: frame })
    })
    ws.on('close', lost)
    ws.on('error', lost)
    ws.on('unexpected-response', (_req, res) => {
      res.resume()
      lost()
    })
  }

  private closeSocket() {
    const entry = this.socket
    if (!entry) return
    this.socket = undefined
    clearInterval(entry.heartbeat)
    clearTimeout(entry.deadline)
    clearTimeout(entry.initial)
    entry.heartbeat = entry.deadline = entry.initial = undefined
    entry.ws.removeAllListeners('message')
    entry.ws.removeAllListeners('close')
    entry.ws.on('error', () => {})
    try {
      if (entry.ws.readyState === WebSocket.CONNECTING) entry.ws.terminate()
      else entry.ws.close(1000)
    } catch {
      entry.ws.terminate()
    }
  }

  private openSource(path: string, line?: number) {
    const binding = this.binding
    if (!binding) return
    let source: GuardedSource
    try {
      source = guardSource(binding.folder, path, line)
    } catch (error) {
      const reason = error instanceof PathRejected ? error.reason : '路径无效'
      this.host.warn?.(`无法在编辑器打开：${reason}`)
      return
    }
    void this.host.openSource(source)
  }
}
