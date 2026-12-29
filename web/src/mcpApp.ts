// ---- MCP Apps guest (docs/CONTRACT.md §10.3) ----
// Runs inside the host's sandboxed iframe (often `origin: "null"`). It never uses fetch,
// WebSocket or history: every read and write is a JSON-RPC `tools/call` to the parent window,
// mapped through the same whitelists as the IDE sidebar.

import type { SnapshotPayload } from './pipeline'
import {
  ApiError,
  hostMutate,
  hostRead,
  loopbackOrigin,
  type BoardMessage,
  type IdeHostState,
  type Transport,
} from './transport'

export const MCP_APP_PROTOCOL = '2026-01-26'
export const POLL_MS = 5000
export const RESIZE_DEBOUNCE_MS = 100
export const MIN_HEIGHT = 360
export const MAX_HEIGHT = 900
/** A host that never answers must not freeze the page: every request settles within this. */
export const RPC_TIMEOUT_MS = 15000
const READ_TOOL = 'glasspipe_app_read'
const MUTATE_TOOL = 'glasspipe_app_mutate'

type Json = Record<string, unknown>
type Ready = Extract<IdeHostState, { status: 'ready' }>
type Target = NonNullable<Ready['initialTarget']>
type Clock = Pick<SnapshotPayload, 'instance_id' | 'stream_id' | 'seq'>
type Timer = ReturnType<typeof setTimeout>

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 500) => (typeof v === 'string' && v && v.length <= max ? v : undefined)
const aborted = () => new DOMException('请求已取消', 'AbortError')
const isAbort = (e: unknown) => (e as Error | undefined)?.name === 'AbortError'
const isTimeout = (e: unknown) => (e as Error | undefined)?.name === 'TimeoutError'
/** Ids are any non-empty string, as the server accepts. */
const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const notAllowed = () =>
  new ApiError(400, { code: 'INVALID_INPUT', error: '对话内嵌视图不支持此操作。', retryable: false })
const hostFailed = (write: boolean) =>
  new ApiError(502, {
    code: 'HOST_ERROR',
    error: '对话宿主没有完成这次请求，请稍后重试。',
    retryable: !write,
  })
const timedOut = (write: boolean) =>
  write
    ? new ApiError(0, { code: 'TIMEOUT', error: '未收到确认，请核对最新状态；未自动重试', retryable: false })
    : new ApiError(0, { code: 'TIMEOUT', error: '对话宿主没有及时回应，请稍后重试。', retryable: true })

class HostError extends Error {
  readonly code?: number
  constructor(error: Json) {
    super(str(error.message) ?? '对话宿主拒绝了请求。')
    this.name = 'HostError'
    this.code = typeof error.code === 'number' ? error.code : undefined
  }
}

const VIEWS = ['journey', 'architecture', 'runs'] as const
function targetOf(v: Json): Target {
  const t: Target = {}
  if (VIEWS.includes(v.view as Target['view'] & string)) t.view = v.view as Target['view']
  const board = id(v.board_id)
  const node = id(v.node_id)
  if (board) t.board_id = board
  if (node) t.node_id = node
  return t
}

/** `structuredContent`, else the JSON in `content[0].text`. */
export function toolEnvelope(result: unknown): Json | undefined {
  if (!isObject(result)) return
  if (isObject(result.structuredContent)) return result.structuredContent
  const first = Array.isArray(result.content) ? result.content[0] : undefined
  if (!isObject(first) || first.type !== 'text' || typeof first.text !== 'string') return
  try {
    const parsed = JSON.parse(first.text)
    return isObject(parsed) ? parsed : undefined
  } catch {
    return
  }
}

const firstText = (result: Json) => {
  const first = Array.isArray(result.content) ? result.content[0] : undefined
  return isObject(first) && first.type === 'text' ? str(first.text, 300) : undefined
}

/** A full URL is accepted only when its origin is the exact loopback daemon origin. */
export function loopbackUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  if (url.username || url.password || !loopbackOrigin(url.origin)) return
  return url.href
}

// Only the spec's theming variables, with plain values: no url(), var(), braces, semicolons or escapes.
const HOST_VARIABLE =
  /^--(?:color-(?:background|text|border|ring)-[a-z]{3,12}|font-(?:sans|mono)|border-radius-(?:xs|sm|md|lg|xl|full)|border-width-regular)$/
const SAFE_VALUE = /^[\w\s#%.,()'"+\-/]+$/
export function hostVariables(styles: unknown): Record<string, string> {
  const vars = isObject(styles) && isObject(styles.variables) ? styles.variables : {}
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(vars)) {
    if (!HOST_VARIABLE.test(key) || typeof raw !== 'string') continue
    const value = raw.trim()
    if (value.length > 200 || !SAFE_VALUE.test(value) || /url\s*\(|var\s*\(|expression|image/i.test(value))
      continue
    out[key] = value
  }
  return out
}

const advanced = (prev: Clock | undefined, next: Clock) =>
  !prev ||
  prev.instance_id !== next.instance_id ||
  prev.stream_id !== next.stream_id ||
  (typeof next.seq === 'number' && typeof prev.seq === 'number' && next.seq > prev.seq)
const clockOf = ({ instance_id, stream_id, seq }: Clock): Clock => ({ instance_id, stream_id, seq })

interface Subscriber {
  generation: number
  project: string
  /** Set once this subscription has seen a snapshot it can trust; until then any read confirms it. */
  confirmed: boolean
  clock?: Clock
  receive: (m: BoardMessage) => void
  disconnected: () => void
}
type Envelope = { ok: true; project_id: string; data: unknown }
interface BoardsRead {
  generation: number
  epoch: number
  promise: Promise<Envelope>
}
export interface McpAppOptions {
  /** Upper bound for any single host request (default {@link RPC_TIMEOUT_MS}). */
  rpcTimeoutMs?: number
}

/** Detaches one caller from a shared promise when its own signal aborts. */
function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(aborted())
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(aborted())
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (v) => {
        signal.removeEventListener('abort', abort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', abort)
        reject(e)
      },
    )
  })
}

export function createMcpAppTransport(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  parent: Pick<Window, 'postMessage'> = window.parent,
  options: McpAppOptions = {},
): Transport {
  const rpcTimeout = options.rpcTimeoutMs ?? RPC_TIMEOUT_MS
  const doc = typeof document === 'undefined' ? undefined : document
  let state: IdeHostState = { generation: 0, status: 'loading', message: '正在等待对话传入项目…' }
  let torn = false
  let sequence = 0
  let subscription = 0
  /** Arguments of the tool call that opened this view (§10.3). Never used to bind a project. */
  let requested: Target & { project_id?: string } = {}
  let link: string | undefined
  /** Snapshot from the tool result, served once to the first boards read. */
  let cached: SnapshotPayload | undefined
  let latest: SnapshotPayload | undefined
  /**
   * True while `latest` reflects the host's last answer. A failed boards read clears it, so a
   * resubscription after a disconnect waits for a fresh read instead of replaying old data.
   */
  let trusted = false
  /** Bumped by every write, so a boards read started before it is never reused after it. */
  let epoch = 0
  let reading: BoardsRead | undefined
  let theme: string | undefined
  let applied: string[] = []
  let pollTimer: Timer | undefined
  let resize: ResizeObserver | undefined
  let resizeTimer: Timer | undefined
  let lastSize = ''
  /** `settle` clears the timeout and abort listener and removes the entry, exactly once. */
  const pending = new Map<number, { bound: boolean; settle: (error: unknown, value?: unknown) => void }>()
  const subscribers = new Map<number, Subscriber>()
  const watchers = new Set<(state: IdeHostState) => void>()
  const ready = () => (state.status === 'ready' ? state : undefined)
  const hidden = () => doc?.visibilityState === 'hidden'

  function post(message: Json) {
    if (!torn) parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
  }
  function notify(method: string, params?: Json) {
    post(params ? { method, params } : { method })
  }
  /**
   * One JSON-RPC request. `bound` calls belong to the current project and are cancelled when it
   * changes. Every path (reply, error, abort, timeout, rebind, teardown) settles it exactly once;
   * a reply that arrives later finds no entry and is ignored.
   */
  function call(method: string, params: Json, bound = false, signal?: AbortSignal): Promise<unknown> {
    if (torn || signal?.aborted) return Promise.reject(aborted())
    const rpc = ++sequence
    return new Promise((resolve, reject) => {
      const abort = () => pending.get(rpc)?.settle(aborted())
      const timer = setTimeout(
        () => pending.get(rpc)?.settle(new DOMException('对话宿主没有及时回应', 'TimeoutError')),
        rpcTimeout,
      )
      signal?.addEventListener('abort', abort, { once: true })
      pending.set(rpc, {
        bound,
        settle: (error, value) => {
          if (!pending.delete(rpc)) return
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          if (error === undefined) resolve(value)
          else reject(error)
        },
      })
      post({ id: rpc, method, params })
    })
  }
  function cancel(all: boolean) {
    for (const entry of [...pending.values()]) if (all || entry.bound) entry.settle(aborted())
  }
  function setState(next: IdeHostState) {
    state = next
    for (const cb of watchers) cb(state)
  }

  async function tool(name: string, args: Json, write: boolean, signal?: AbortSignal): Promise<Envelope> {
    let result: unknown
    try {
      result = await call('tools/call', { name, arguments: args }, true, signal)
    } catch (error) {
      if (isAbort(error)) throw error
      throw isTimeout(error) ? timedOut(write) : hostFailed(write)
    }
    const envelope = toolEnvelope(result)
    if (envelope?.ok === true && typeof envelope.project_id === 'string') return envelope as Envelope
    if (envelope?.ok === false) {
      const error = isObject(envelope.error) ? envelope.error : {}
      throw new ApiError(typeof envelope.status === 'number' ? envelope.status : 500, {
        error: str(error.error),
        code: str(error.code, 100),
        project_id: id(error.project_id),
        // A failed write is never replayed automatically.
        retryable: write ? false : typeof error.retryable === 'boolean' ? error.retryable : undefined,
      })
    }
    throw hostFailed(write)
  }

  // ---- live sync: visibility-aware polling ----
  function observe(data: unknown, generation: number) {
    const bound = ready()
    if (!bound || generation !== bound.generation) return
    if (!isObject(data) || data.project_id !== bound.project_id || !isObject(data.boards)) return
    const snapshot = data as unknown as SnapshotPayload
    trusted = true
    if (!latest || advanced(latest, snapshot)) latest = snapshot
    for (const sub of [...subscribers.values()]) {
      if (sub.generation !== generation || sub.project !== snapshot.project_id) continue
      // A fresh read always confirms a waiting subscription, even at the same seq.
      if (sub.confirmed && !advanced(sub.clock, snapshot)) continue
      sub.confirmed = true
      sub.clock = clockOf(snapshot)
      sub.receive({ ...snapshot, type: 'snapshot' })
    }
  }
  /**
   * The one boards read in flight. Polls, visibility refreshes and page reads join it, unless a
   * write landed after it started: then a new read replaces it so callers see the write.
   */
  function readBoards(bound: Ready): Promise<Envelope> {
    if (reading && reading.generation === bound.generation && reading.epoch === epoch) return reading.promise
    const generation = bound.generation
    const promise = tool(READ_TOOL, { project_id: bound.project_id, op: 'boards' }, false).then(
      (envelope) => {
        if (state.generation === generation && envelope.project_id === bound.project_id)
          observe(envelope.data, generation)
        return envelope
      },
      (error) => {
        if (state.generation === generation && !isAbort(error)) trusted = false
        throw error
      },
    )
    const entry: BoardsRead = { generation, epoch, promise }
    reading = entry
    const clear = () => {
      if (reading === entry) reading = undefined
    }
    promise.then(clear, clear)
    return promise
  }
  function stopTimer() {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
  function schedule() {
    stopTimer()
    if (!torn && subscribers.size && !hidden()) pollTimer = setTimeout(poll, POLL_MS)
  }
  function refresh() {
    if (!subscribers.size) return
    stopTimer()
    void poll()
  }
  async function poll() {
    pollTimer = undefined
    const bound = ready()
    // Checked at dispatch time: a hidden page sends nothing, whatever queued this poll.
    if (torn || !bound || !subscribers.size || hidden()) return
    const generation = bound.generation
    try {
      await readBoards(bound)
    } catch (error) {
      // A timeout counts as a lost connection; the session reconnects with backoff.
      if (!torn && !isAbort(error) && state.generation === generation)
        for (const [key, sub] of [...subscribers])
          if (sub.generation === generation) {
            subscribers.delete(key)
            sub.disconnected()
          }
    } finally {
      if (state.generation === generation) schedule()
    }
  }
  const onVisibility = () => (hidden() ? stopTimer() : refresh())

  /** After a write: later boards reads must start fresh, and one refresh shows the change. */
  function changed() {
    epoch++
    refresh()
  }

  // ---- host context: theme and whitelisted CSS variables ----
  function clearVariables(root: HTMLElement) {
    for (const key of applied) root.style.removeProperty(key)
    applied = []
  }
  function applyContext(context: Json) {
    const root = doc?.documentElement
    if (!root) return
    const styled = isObject(context.styles)
    if ((context.theme === 'dark' || context.theme === 'light') && context.theme !== theme) {
      theme = context.theme
      root.dataset.theme = theme
      root.style.colorScheme = theme
      // Variables tuned for the previous theme would fight the new one.
      if (!styled) clearVariables(root)
    }
    if (!styled) return
    clearVariables(root)
    for (const [key, value] of Object.entries(hostVariables(context.styles))) {
      root.style.setProperty(key, value)
      applied.push(key)
    }
  }

  function observeSize() {
    const root = doc?.documentElement
    if (!root || typeof ResizeObserver === 'undefined') return
    const report = () => {
      resizeTimer = undefined
      if (torn) return
      const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(root.scrollHeight) || 0))
      const width = Math.max(0, Math.ceil(root.clientWidth) || 0)
      const key = `${width}x${height}`
      if (key === lastSize) return
      lastSize = key
      notify('ui/notifications/size-changed', { width, height })
    }
    resize = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(report, RESIZE_DEBOUNCE_MS)
    })
    resize.observe(root)
  }

  // ---- host → guest notifications ----
  function onToolInput(params: Json) {
    const args = isObject(params.arguments) ? params.arguments : {}
    requested = { ...targetOf(args), project_id: id(args.project_id) }
  }
  function onToolResult(result: Json) {
    const glasspipe = isObject(result._meta) && isObject(result._meta.glasspipe) ? result._meta.glasspipe : undefined
    const envelope = toolEnvelope(result)
    const info = { ...glasspipe, ...envelope }
    // The project comes only from the result, never from the tool input.
    const project_id = result.isError === true ? undefined : id(info.project_id)
    if (!project_id) {
      cancel(false)
      link = cached = latest = undefined
      trusted = false
      const detail = firstText(result)
      return setState({
        generation: state.generation + 1,
        status: 'error',
        message: detail ? `无法打开项目地图：${detail}` : '没有收到项目信息，请在对话里重新打开 Glasspipe。',
      })
    }
    const candidate = glasspipe?.snapshot
    const snapshot =
      isObject(candidate) && candidate.project_id === project_id && isObject(candidate.boards)
        ? (candidate as unknown as SnapshotPayload)
        : undefined
    const url = loopbackUrl(info.url)
    const { project_id: _input, ...asked } = requested
    const initialTarget = { ...asked, ...targetOf(info) }
    const current = ready()
    if (
      current &&
      current.project_id === project_id &&
      JSON.stringify(current.initialTarget ?? {}) === JSON.stringify(initialTarget)
    ) {
      // Same view re-delivered: keep the page, just take any newer data.
      link = url ?? link
      if (snapshot) observe(snapshot, current.generation)
      return
    }
    cancel(false)
    link = url
    cached = latest = snapshot
    trusted = !!snapshot
    reading = undefined
    setState({
      generation: state.generation + 1,
      status: 'ready',
      project_id,
      project_name: str(info.project_name, 200) ?? snapshot?.project_name ?? '当前项目',
      folder_name: str(info.project_name, 200) ?? project_id,
      origin: url ? new URL(url).origin : undefined,
      initialTarget: Object.keys(initialTarget).length ? initialTarget : undefined,
    })
  }

  function teardown() {
    if (torn) return
    torn = true
    stopTimer()
    clearTimeout(resizeTimer)
    resize?.disconnect()
    resize = undefined
    target.removeEventListener('message', onMessage as EventListener)
    doc?.removeEventListener('visibilitychange', onVisibility)
    cancel(true)
    subscribers.clear()
    cached = latest = reading = undefined
    trusted = false
  }

  function onMessage(event: MessageEvent) {
    if (torn || event.source !== parent) return
    const message = event.data
    if (!isObject(message) || message.jsonrpc !== '2.0') return
    const id = message.id
    if (typeof message.method !== 'string') {
      if (typeof id !== 'number') return
      const entry = pending.get(id)
      if (!entry) return
      if (isObject(message.error)) entry.settle(new HostError(message.error))
      else entry.settle(undefined, message.result)
      return
    }
    const params = isObject(message.params) ? message.params : {}
    const answer = typeof id === 'number' || typeof id === 'string'
    switch (message.method) {
      case 'ui/notifications/tool-input':
        return onToolInput(params)
      case 'ui/notifications/tool-result':
        return onToolResult(params)
      case 'ui/notifications/host-context-changed':
        return applyContext(params)
      case 'ui/resource-teardown':
        if (answer) post({ id, result: {} })
        return teardown()
      case 'ping':
        if (answer) post({ id, result: {} })
        return
      default:
        if (answer) post({ id, error: { code: -32601, message: 'Method not found' } })
    }
  }

  const transport: Transport = {
    baseUrl: '',
    capabilities: {
      mode: 'mcp-app',
      readonly: false,
      canSwitchProject: false,
      canOpenSource: false,
      get canOpenInBrowser() {
        return !!link && !!ready()
      },
      canSendMessage: true,
    },
    request<T>(path: string, init?: RequestInit): Promise<T> {
      const method = (init?.method ?? 'GET').toUpperCase()
      const write = method !== 'GET'
      let name: string
      let args: Json
      let project: string | undefined
      if (!write) {
        const read = init?.body == null ? hostRead(path) : null
        if (!read) return Promise.reject(notAllowed())
        name = READ_TOOL
        args = { op: read.op }
        if (Object.keys(read.args).length) args.args = read.args
        project = read.project
      } else {
        const change = hostMutate(path, method, init?.body)
        if (!change) return Promise.reject(notAllowed())
        name = MUTATE_TOOL
        args = { op: change.op }
        if (change.args) args.args = change.args
        if (change.body) args.body = change.body
        project = change.project
      }
      const bound = ready()
      if (torn || !bound)
        return Promise.reject(
          new ApiError(503, { code: 'HOST_NOT_READY', error: '对话尚未传入项目。', retryable: !write }),
        )
      if (project !== undefined && project !== bound.project_id) return Promise.reject(aborted())
      if (init?.signal?.aborted) return Promise.reject(aborted())
      const boards = args.op === 'boards'
      if (boards && cached) {
        const snapshot = cached
        cached = undefined
        if (snapshot.project_id === bound.project_id) return Promise.resolve(snapshot as T)
      }
      const generation = bound.generation
      const signal = init?.signal ?? undefined
      const settled = boards
        ? withSignal(readBoards(bound), signal)
        : tool(name, { project_id: bound.project_id, ...args }, write, signal).then(
            (envelope) => {
              if (write) changed()
              return envelope
            },
            (error) => {
              // The write may have landed: re-read so the page can show its result. Never resend it.
              if (write && error instanceof ApiError && error.code === 'TIMEOUT') changed()
              throw error
            },
          )
      return settled.then((envelope) => {
        if (state.generation !== generation || envelope.project_id !== bound.project_id) throw aborted()
        return envelope.data as T
      })
    },
    subscribe(projectId, receive, disconnected) {
      const bound = ready()
      if (torn || !bound || bound.project_id !== projectId) {
        queueMicrotask(disconnected)
        return () => {}
      }
      const key = ++subscription
      const sub: Subscriber = { generation: bound.generation, project: projectId, confirmed: false, receive, disconnected }
      subscribers.set(key, sub)
      const known = trusted && latest?.project_id === projectId ? latest : undefined
      if (known) {
        // The host's answer is still current (first hydration, no failure since): confirm at once.
        queueMicrotask(() => {
          if (subscribers.get(key) !== sub || sub.confirmed) return
          sub.confirmed = true
          sub.clock = clockOf(known)
          receive({ ...known, type: 'snapshot' })
        })
        schedule()
      } else refresh() // joins a boards read already in flight; its failure reports a disconnect
      return () => {
        if (subscribers.delete(key) && !subscribers.size) stopTimer()
      }
    },
    openInBrowser() {
      if (link && ready()) call('ui/open-link', { url: link }).catch(() => {})
    },
    async sendMessage(text: string) {
      const body = text.trim()
      if (!body) return
      const result = await call('ui/message', { role: 'user', content: [{ type: 'text', text: body }] })
      if (isObject(result) && result.isError === true) throw new Error('对话没有接收这条消息。')
    },
    apiOrigin() {
      return loopbackOrigin(ready()?.origin)
    },
    subscribeHostState(cb) {
      watchers.add(cb)
      cb(state)
      return () => {
        watchers.delete(cb)
      }
    },
  }

  target.addEventListener('message', onMessage as EventListener)
  doc?.addEventListener('visibilitychange', onVisibility)
  if (doc) doc.documentElement.dataset.host = 'mcp-app'
  if ((parent as unknown) === (target as unknown)) {
    state = { generation: 0, status: 'unsupported', message: '请在支持 MCP Apps 的 AI 对话中打开 Glasspipe。' }
  } else {
    call('ui/initialize', {
      protocolVersion: MCP_APP_PROTOCOL,
      appInfo: { name: 'glasspipe', version: '1.3.0' },
      appCapabilities: {},
    }).then(
      (result) => {
        if (torn) return
        applyContext(isObject(result) && isObject(result.hostContext) ? result.hostContext : {})
        notify('ui/notifications/initialized')
        observeSize()
      },
      () => {
        if (!torn && state.status === 'loading')
          setState({ generation: state.generation, status: 'error', message: '对话宿主未完成连接，请重新打开 Glasspipe。' })
      },
    )
  }
  return transport
}
