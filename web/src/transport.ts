import type { ApiErrorBody, LiveActivity, PipelineBoard, SnapshotPayload } from './pipeline'
import { createMcpAppTransport } from './mcpApp'

export type BoardMessage = Partial<SnapshotPayload> & {
  type: 'snapshot' | 'activity_updated' | 'board_updated' | 'requests_updated' | 'runs_updated'
  activity?: LiveActivity | null
  board?: PipelineBoard
}

export interface HostCapabilities {
  readonly mode: 'browser' | 'ide' | 'mcp-app'
  readonly readonly: boolean
  readonly canSwitchProject: boolean
  readonly canOpenSource: boolean
  readonly canOpenInBrowser: boolean
  /** The host chat accepts a follow-up message from the page (MCP Apps `ui/message`). */
  readonly canSendMessage?: boolean
}

export type IdeHostState =
  | {
      generation: number
      status: 'ready'
      project_id: string
      project_name: string
      folder_name: string
      /** Verified loopback origin of the daemon, for copyable HTTP/MCP snippets. */
      origin?: string
      /** Where the host asked the page to open first (MCP Apps tool arguments). */
      initialTarget?: { view?: 'journey' | 'architecture' | 'runs'; board_id?: string; node_id?: string }
    }
  | {
      generation: number
      status: 'loading' | 'empty' | 'ambiguous' | 'untrusted' | 'unsupported' | 'error'
      message: string
      canSelectFolder?: boolean
      canRetry?: boolean
    }

export interface Transport {
  readonly baseUrl: string
  readonly capabilities: HostCapabilities
  request<T>(path: string, init?: RequestInit): Promise<T>
  subscribe(projectId: string, receive: (message: BoardMessage) => void, disconnected: () => void): () => void
  openSource?(path: string, line?: number): void
  openInBrowser?(): void
  selectFolder?(): void
  refreshHost?(): void
  subscribeHostState?(cb: (state: IdeHostState) => void): () => void
  /** Sends text into the host chat as the user's next message. */
  sendMessage?(text: string): Promise<void>
  /**
   * Origin to show in copyable HTTP/MCP snippets: the page origin in the browser, the host's
   * verified loopback origin in the IDE (undefined until a project is bound).
   */
  apiOrigin(): string | undefined
}

/** Only an exact loopback http origin from the host is shown; anything else is ignored. */
export const loopbackOrigin = (value: unknown) =>
  typeof value === 'string' &&
  /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.test(value) &&
  Number(value.split(':')[2]) <= 65535
    ? value
    : undefined

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly project_id?: string
  readonly retryable?: boolean

  constructor(status: number, body?: Partial<ApiErrorBody> | null) {
    super(body?.error || `请求失败 (${status})`)
    this.name = 'ApiError'
    this.status = status
    this.code = body?.code || 'HTTP_ERROR'
    this.project_id = body?.project_id
    this.retryable = body?.retryable
  }
}

const baseUrl = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '').replace(/\/api\/boards$/, '')

export const browserTransport: Transport = {
  baseUrl,
  apiOrigin: () => (typeof window === 'undefined' ? undefined : window.location.origin),
  capabilities: {
    mode: 'browser',
    readonly: false,
    canSwitchProject: true,
    canOpenSource: false,
    canOpenInBrowser: false,
  },
  async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response
    try {
      response = await fetch(baseUrl + path, { cache: 'no-store', ...init })
    } catch (error) {
      if (init?.signal?.aborted) throw error
      throw new ApiError(0, {
        code: 'NETWORK_ERROR',
        error: '无法连接项目服务，请检查连接。',
        retryable: !init?.method || init.method === 'GET',
      })
    }
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null))
    return response.json()
  },
  subscribe(projectId, receive, disconnected) {
    const url = new URL(import.meta.env.VITE_WS_URL || '/ws', window.location.origin)
    if (url.protocol === 'http:' || url.protocol === 'https:')
      url.protocol = url.protocol.replace('http', 'ws')
    url.searchParams.set('project_id', projectId)
    const socket = new WebSocket(url)
    let disposed = false
    let heartbeat: number | undefined
    let deadline = window.setTimeout(close, 10000)
    function dispose() {
      if (disposed) return
      disposed = true
      clearInterval(heartbeat)
      clearTimeout(deadline)
      socket.onmessage = socket.onclose = socket.onerror = null
      socket.close()
    }
    function close() {
      if (disposed) return
      dispose()
      disconnected()
    }
    socket.onclose = socket.onerror = close
    socket.onmessage = ({ data }) => {
      if (disposed) return
      let frame
      try {
        frame = JSON.parse(data)
      } catch {
        return
      }
      if (frame?.type === 'pong') {
        if (heartbeat) clearTimeout(deadline)
        return
      }
      if (frame?.project_id !== projectId) return
      if (!heartbeat && frame.type === 'snapshot' && frame.boards) {
        clearTimeout(deadline)
        heartbeat = window.setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) return
          socket.send(JSON.stringify({ type: 'ping' }))
          deadline = window.setTimeout(close, 8000)
        }, 15000)
      }
      receive(frame)
    }
    return dispose
  },
}

// ---- IDE webview host (docs/CONTRACT.md §7.4.2, §9) ----
// The webview never talks to the daemon. Every request goes to the extension host, which
// proxies a fixed set of GET reads and exactly five writes (§9.1: createRequest,
// updateRequest, deleteRequest, rescan, deleteRun) for the project it bound itself.

export type HostReadOp = 'boards' | 'file' | 'diff' | 'search' | 'activity' | 'requests' | 'runs' | 'run'
export type HostMutateOp = 'createRequest' | 'updateRequest' | 'deleteRequest' | 'rescan' | 'deleteRun'

interface VsCodeApi {
  postMessage(message: unknown): void
}
declare global {
  interface Window {
    __GLASSPIPE_HOST__?: { mode?: string; logo?: string }
    acquireVsCodeApi?: () => VsCodeApi
  }
}

type HostMessage =
  | ({ type: 'state' } & IdeHostState)
  | { type: 'reply'; id: string; generation: number; project_id?: string; ok: true; data: unknown }
  | {
      type: 'reply'
      id: string
      generation: number
      project_id?: string
      ok: false
      status: number
      error: ApiErrorBody
    }
  | { type: 'event'; generation: number; project_id: string; event: BoardMessage }
  | { type: 'disconnected'; generation: number; project_id: string }

const notAllowed = () =>
  new ApiError(400, { code: 'INVALID_INPUT', error: '侧边栏不支持此操作。', retryable: false })
const aborted = () => new DOMException('请求已取消', 'AbortError')

/** Maps a same-origin API path to a whitelisted host read. Anything else is refused. */
export function hostRead(
  path: string,
): { op: HostReadOp; args: Record<string, string>; project?: string } | null {
  let url: URL
  try {
    url = new URL(path, 'http://host.invalid')
  } catch {
    return null
  }
  if (url.origin !== 'http://host.invalid') return null
  const params = url.searchParams
  const project = params.getAll('project_id')
  if (project.length > 1) return null
  params.delete('project_id')
  const args: Record<string, string> = {}
  for (const [key, value] of params) {
    if (key in args) return null
    args[key] = value
  }
  const fixed: Record<string, HostReadOp> = {
    '/api/boards': 'boards',
    '/api/file': 'file',
    '/api/diff': 'diff',
    '/api/search': 'search',
    '/api/activity': 'activity',
    '/api/requests': 'requests',
    '/api/runs': 'runs',
  }
  const op = fixed[url.pathname]
  if (op) return { op, args, project: project[0] }
  const run = /^\/api\/runs\/([^/]+)$/.exec(url.pathname)
  if (!run || 'run_id' in args) return null
  let runId: string
  try {
    runId = decodeURIComponent(run[1])
  } catch {
    return null
  }
  return { op: 'run', args: { ...args, run_id: runId }, project: project[0] }
}

const segment = (pattern: RegExp, pathname: string) => {
  const match = pattern.exec(pathname)
  if (!match) return undefined
  try {
    return decodeURIComponent(match[1])
  } catch {
    return undefined
  }
}

/** Maps a same-origin write to one of the five host mutations (§9). Anything else is refused. */
export function hostMutate(
  path: string,
  method: string,
  body: unknown,
): {
  op: HostMutateOp
  args?: Record<string, string>
  body?: Record<string, unknown>
  project?: string
} | null {
  let url: URL
  try {
    url = new URL(path, 'http://host.invalid')
  } catch {
    return null
  }
  if (url.origin !== 'http://host.invalid') return null
  const project = url.searchParams.getAll('project_id')
  // Only the host's own project parameter may appear; nothing else rides on the URL.
  if (project.length > 1 || [...url.searchParams.keys()].some((k) => k !== 'project_id')) return null
  let parsed: Record<string, unknown> | undefined
  if (body != null) {
    if (typeof body !== 'string') return null
    try {
      parsed = JSON.parse(body)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  }
  const m = method.toUpperCase()
  const p = url.pathname
  const only = <T>(value: T) => ({ ...value, project: project[0] })
  if (p === '/api/requests' && m === 'POST' && parsed)
    return only({ op: 'createRequest' as const, body: parsed })
  if (p === '/api/projects/rescan' && m === 'POST' && !parsed) return only({ op: 'rescan' as const })
  const request = segment(/^\/api\/requests\/([^/]+)$/, p)
  if (request && m === 'PATCH' && parsed)
    return only({ op: 'updateRequest' as const, args: { request_id: request }, body: parsed })
  if (request && m === 'DELETE' && !parsed)
    return only({ op: 'deleteRequest' as const, args: { request_id: request } })
  const run = segment(/^\/api\/runs\/([^/]+)$/, p)
  if (run && m === 'DELETE' && !parsed) return only({ op: 'deleteRun' as const, args: { run_id: run } })
  return null
}

export function createVscodeTransport(
  api: VsCodeApi,
  target: Pick<Window, 'addEventListener'> = window,
): Transport {
  let state: IdeHostState | undefined
  let sequence = 0
  let latestSubscription = 0
  const pending = new Map<
    string,
    { generation: number; resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >()
  const subscribers = new Map<
    number,
    { generation: number; project: string; receive: (m: BoardMessage) => void; disconnected: () => void }
  >()
  const watchers = new Set<(state: IdeHostState) => void>()
  const ready = () => (state?.status === 'ready' ? state : undefined)

  target.addEventListener('message', (event) => {
    const message = (event as MessageEvent).data as HostMessage | undefined
    if (!message || typeof message !== 'object' || typeof message.generation !== 'number') return
    if (message.type === 'state') {
      const { type: _type, ...next } = message
      if (state && next.generation < state.generation) return
      if (!state || next.generation !== state.generation) {
        for (const [id, call] of pending) {
          pending.delete(id)
          call.reject(aborted())
        }
      }
      state = next as IdeHostState
      for (const cb of watchers) cb(state)
      return
    }
    const bound = ready()
    if (!bound || message.generation !== bound.generation) return
    if (message.type === 'reply') {
      const call = pending.get(message.id)
      if (!call || call.generation !== message.generation) return
      pending.delete(message.id)
      if (message.project_id !== undefined && message.project_id !== bound.project_id) call.reject(aborted())
      else if (message.ok) call.resolve(message.data)
      else call.reject(new ApiError(message.status, message.error))
      return
    }
    if (message.project_id !== bound.project_id) return
    for (const sub of subscribers.values()) {
      if (sub.generation !== message.generation || sub.project !== message.project_id) continue
      if (message.type === 'event') {
        if (message.event?.project_id === sub.project) sub.receive(message.event)
      } else if (message.type === 'disconnected') sub.disconnected()
    }
  })

  const transport: Transport = {
    baseUrl: '',
    capabilities: {
      mode: 'ide',
      readonly: false,
      canSwitchProject: false,
      canOpenSource: true,
      canOpenInBrowser: true,
    },
    request<T>(path: string, init?: RequestInit): Promise<T> {
      const method = (init?.method ?? 'GET').toUpperCase()
      const write = method !== 'GET'
      let message: Record<string, unknown>
      let project: string | undefined
      if (!write) {
        const read = init?.body == null ? hostRead(path) : null
        if (!read) return Promise.reject(notAllowed())
        message = { type: 'read', op: read.op, args: read.args }
        project = read.project
      } else {
        const change = hostMutate(path, method, init?.body)
        if (!change) return Promise.reject(notAllowed())
        message = { type: 'mutate', op: change.op }
        if (change.args) message.args = change.args
        if (change.body) message.body = change.body
        project = change.project
      }
      const bound = ready()
      if (!bound)
        return Promise.reject(
          new ApiError(503, { code: 'HOST_NOT_READY', error: '编辑器尚未连接项目。', retryable: !write }),
        )
      if (project !== undefined && project !== bound.project_id) return Promise.reject(aborted())
      const signal = init?.signal
      if (signal?.aborted) return Promise.reject(aborted())
      const id = `r${++sequence}`
      return new Promise<T>((resolve, reject) => {
        const abort = () => {
          if (pending.delete(id)) reject(aborted())
        }
        signal?.addEventListener('abort', abort, { once: true })
        pending.set(id, {
          generation: bound.generation,
          resolve: (v) => {
            signal?.removeEventListener('abort', abort)
            resolve(v as T)
          },
          reject: (e) => {
            signal?.removeEventListener('abort', abort)
            reject(e)
          },
        })
        api.postMessage({ ...message, id, generation: bound.generation })
      })
    },
    subscribe(projectId, receive, disconnected) {
      const bound = ready()
      const key = ++latestSubscription
      if (!bound || bound.project_id !== projectId) {
        queueMicrotask(disconnected)
        return () => {}
      }
      const generation = bound.generation
      subscribers.set(key, { generation, project: projectId, receive, disconnected })
      api.postMessage({ type: 'subscribe', generation })
      return () => {
        if (!subscribers.delete(key)) return
        // A newer subscription owns the host socket; leave it open.
        if (key === latestSubscription) api.postMessage({ type: 'unsubscribe', generation })
      }
    },
    openSource(path, line) {
      const message: { type: 'openSource'; path: string; line?: number } = { type: 'openSource', path }
      if (line != null && Number.isFinite(line)) message.line = Math.trunc(line)
      api.postMessage(message)
    },
    openInBrowser() {
      api.postMessage({ type: 'openInBrowser' })
    },
    selectFolder() {
      api.postMessage({ type: 'selectFolder' })
    },
    refreshHost() {
      api.postMessage({ type: 'refresh' })
    },
    apiOrigin() {
      return loopbackOrigin(ready()?.origin)
    },
    subscribeHostState(cb) {
      watchers.add(cb)
      if (state) cb(state)
      return () => {
        watchers.delete(cb)
      }
    },
  }
  api.postMessage({ type: 'ready' })
  return transport
}

function detectTransport(): Transport {
  if (typeof window === 'undefined') return browserTransport
  // MCP Apps iframe (§10.3): every call goes to the parent window; never fetch or WebSocket.
  if (window.__GLASSPIPE_HOST__?.mode === 'mcp-app') return createMcpAppTransport()
  if (window.__GLASSPIPE_HOST__?.mode === 'vscode' && typeof window.acquireVsCodeApi === 'function')
    return createVscodeTransport(window.acquireVsCodeApi())
  return browserTransport
}

export const defaultTransport: Transport = detectTransport()
