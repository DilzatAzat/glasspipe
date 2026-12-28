import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mergeFrame, sameStream } from './boardStream'
import type {
  AiRequest,
  ProjectSummary,
  ProjectsListResponse,
  ResolveProjectResponse,
  SnapshotPayload,
} from './pipeline'
import { pushProjectUrl } from './projectRoute'
import { ApiError, defaultTransport, type BoardMessage, type Transport } from './transport'
import { mergeSignals } from './abort'

export type Connection = 'connected' | 'reconnecting' | 'disconnected'
export type ProjectTarget = { project_id: string } | { project_dir: string }
export type BoardActions = ReturnType<typeof useBoards>

interface View {
  snapshot?: SnapshotPayload
  connection: Connection
  routeError?: ApiError
  notice?: string
  failed?: boolean
}
const initial: View = { connection: 'reconnecting' }
const restartNotice = '项目服务已重启，正在同步。未自动重发写入操作，请先核对结果。'
const cancelled = () => new DOMException('项目已重新加载', 'AbortError')
const serviceCodes = ['DAEMON_DRAINING', 'ACCESS_DENIED']
const projectCodes = ['PROJECT_OFFLINE', 'PROJECT_UNKNOWN', ...serviceCodes]
const routeCodes = ['INVALID_SELECTOR', ...projectCodes]

// The registry can change without a broadcast to this project. Read it only
// while a selector is visible and keep the snapshot list as a fallback.
export function useProjectList(enabled: boolean, transport: Transport = defaultTransport) {
  const [projects, setProjects] = useState<ProjectSummary[]>()
  // The IDE host is bound to one folder and cannot list or switch projects.
  enabled &&= transport.capabilities.canSwitchProject
  useEffect(() => {
    if (!enabled) {
      setProjects(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    transport
      .request<ProjectsListResponse>('/api/projects', { signal })
      .then(({ projects }) => {
        if (!signal.aborted) setProjects(projects)
      })
      .catch(() => {
        if (!signal.aborted) setProjects(undefined)
      })
    return () => controller.abort()
  }, [enabled, transport])
  return enabled ? projects : undefined
}

// Each set of actions belongs to one route lifetime, even across A → B → A.
export function createSession(projectId: string | null, transport: Transport, render: (state: View) => void) {
  // The IDE host talks to a loopback daemon, so the browser's internet status says nothing about it.
  const browser = transport.capabilities.mode === 'browser'
  const online = () => !browser || navigator.onLine
  let view = initial
  let generation = 0
  let lifetime: AbortController
  let pending: AbortController | undefined
  let unsubscribe: (() => void) | undefined
  let timer: number | undefined
  let attempt = 0
  let socketGeneration = 0
  let baseline = false
  let confirmations = 0
  let streamEpoch = 0
  let resolving = 0
  let gapThrough: number | undefined
  const retired = new Set<string>()
  const streamKey = (s: Partial<SnapshotPayload>) => JSON.stringify([s.instance_id, s.stream_id])
  const current = (token: number, id: string | null) =>
    generation === token && projectId === id && !lifetime.signal.aborted

  function patch(change: Partial<View>) {
    view = { ...view, ...change }
    render(view)
  }
  function disconnect() {
    socketGeneration++
    baseline = false
    gapThrough = undefined
    clearTimeout(timer)
    unsubscribe?.()
    unsubscribe = undefined
  }
  function stop() {
    generation++
    disconnect()
    pending?.abort()
    lifetime.abort()
    if (browser) {
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', reconnect)
    }
  }
  function showRouteError(error: ApiError) {
    stop()
    patch({ snapshot: undefined, connection: 'disconnected', routeError: error })
  }

  function receive(frame: BoardMessage, fromSocket: boolean) {
    if (frame.project_id !== projectId || retired.has(streamKey(frame))) return
    if (!baseline && frame.type !== 'snapshot') return
    const prev = view.snapshot
    const changed = prev && !sameStream(prev, frame)
    if (changed && frame.type !== 'snapshot') {
      if (frame.instance_id && frame.instance_id !== prev.instance_id) {
        patch({ notice: restartNotice })
        reconnect()
      }
      return
    }
    const next = mergeFrame(prev, frame)
    if (next === 'gap') {
      // A GET started before the gap cannot be relied on to include it.
      const first = gapThrough === undefined
      gapThrough = Math.max(gapThrough ?? 0, frame.seq!)
      if (first) void hydrate()
      return
    }
    // REST may be ahead of this socket's first snapshot. Keep the higher watermark,
    // but unlock deltas as soon as the socket confirms the same stream.
    if (fromSocket && !baseline && next) {
      baseline = true
      confirmations++
      attempt = 0
      patch({ connection: 'connected', failed: false })
    }
    if (!next || next === 'confirmed') return
    if (changed || (gapThrough !== undefined && next.seq! >= gapThrough)) gapThrough = undefined
    if (changed) {
      retired.add(streamKey(prev))
      streamEpoch++
      if (prev.instance_id !== next.instance_id) patch({ notice: restartNotice })
    }
    patch({ snapshot: next, failed: false })
  }

  async function hydrate(onDefault?: (id: string) => void) {
    const id = projectId,
      token = generation,
      epoch = streamEpoch
    const confirmed = confirmations,
      target = gapThrough
    pending?.abort()
    const read = new AbortController()
    pending = read
    const timeout = window.setTimeout(() => read.abort(), 8000)
    read.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    try {
      const query = id === null ? '' : `?project_id=${encodeURIComponent(id)}`
      const data = await transport.request<SnapshotPayload>('/api/boards' + query, { signal: read.signal })
      if (!current(token, id) || pending !== read || epoch !== streamEpoch) return
      if (!data.boards || !data.project_id || (id !== null && data.project_id !== id))
        throw new Error('项目不匹配')
      if (id === null) {
        projectId = data.project_id
        onDefault!(projectId)
        if (!current(token, data.project_id)) return
      }
      // Only the socket can replace a live stream. A read racing its first frame may be obsolete.
      if ((baseline || confirmed !== confirmations) && view.snapshot && !sameStream(view.snapshot, data)) {
        if (confirmed === confirmations && (target !== undefined || !retired.has(streamKey(data))))
          reconnect()
        return
      }
      receive({ ...data, type: 'snapshot' }, false)
      if (id === null) subscribe(data.project_id)
      // Further frames may have skipped ahead while this GET was in flight.
      if (gapThrough !== undefined) {
        if (target === gapThrough) reconnect()
        else void hydrate()
      }
    } catch (error) {
      if (!current(token, id) || pending !== read || epoch !== streamEpoch) return
      if (confirmed !== confirmations) return
      if (
        error instanceof ApiError &&
        routeCodes.includes(error.code) &&
        (!error.project_id || !id || error.project_id === id)
      ) {
        showRouteError(error)
      } else if (!view.snapshot) {
        patch({ failed: true })
      } else if (baseline) reconnect()
    } finally {
      clearTimeout(timeout)
      if (pending === read) pending = undefined
    }
  }

  function reconnect() {
    disconnect()
    const token = generation,
      id = projectId,
      socket = socketGeneration
    patch({ connection: online() ? 'reconnecting' : 'disconnected' })
    if (online()) {
      timer = window.setTimeout(
        () => {
          if (current(token, id) && socket === socketGeneration) connect()
        },
        Math.min(1000 * 2 ** attempt++, 30000),
      )
    }
  }
  function subscribe(id: string) {
    if (!online()) return reconnect()
    const token = generation,
      socket = socketGeneration
    const live = () => current(token, id) && socketGeneration === socket
    try {
      unsubscribe = transport.subscribe(
        id,
        (frame) => {
          if (live() && frame.project_id === id) receive(frame, true)
        },
        () => {
          if (live()) reconnect()
        },
      )
    } catch {
      reconnect()
    }
  }
  function connect() {
    if (!projectId || lifetime.signal.aborted) return
    disconnect()
    void hydrate()
    subscribe(projectId)
  }
  function start(onDefault: (id: string) => void) {
    lifetime = new AbortController()
    render(initial)
    if (browser) {
      window.addEventListener('online', connect)
      window.addEventListener('offline', reconnect)
    }
    if (projectId !== null) connect()
    else {
      const token = generation
      queueMicrotask(() => {
        if (current(token, null)) void hydrate(onDefault)
      })
    }
    return stop
  }

  async function projectRequest<T>(path: string, init?: RequestInit): Promise<T> {
    const token = generation,
      id = projectId,
      epoch = streamEpoch
    if (!id || !current(token, id)) throw cancelled()
    // Only path and query are sent, so the base just parses relative paths (webviews have no http origin).
    const url = new URL(path, 'http://localhost')
    url.searchParams.set('project_id', id)
    const merged = init?.signal ? mergeSignals(init.signal, lifetime.signal) : undefined
    const signal = merged?.signal ?? lifetime.signal
    try {
      const result = await transport.request<T & { project_id: string }>(url.pathname + url.search, {
        ...init,
        signal,
      })
      if (!current(token, id) || epoch !== streamEpoch || result.project_id !== id) throw cancelled()
      return result
    } catch (error) {
      if (!current(token, id) || epoch !== streamEpoch) throw cancelled()
      if (error instanceof ApiError) {
        if (error.project_id && error.project_id !== id) throw cancelled()
        if (error.status === 409 && error.code === 'PROJECT_MISMATCH') {
          patch({ notice: '项目不匹配，请核对当前链接。未自动重发操作。' })
          void hydrate()
        } else if (error.status === 409 && error.code === 'REQUEST_REVISION_CONFLICT') {
          error.message = '待办已更新，请查看最新状态后再操作。'
          void hydrate()
        } else if (projectCodes.includes(error.code)) showRouteError(error)
      }
      throw error
    } finally {
      merged?.release()
    }
  }

  async function switchProject(target: ProjectTarget) {
    const token = generation,
      id = projectId,
      epoch = streamEpoch,
      request = ++resolving
    if (!current(token, id)) throw cancelled()
    let result: ResolveProjectResponse
    try {
      result = await transport.request<ResolveProjectResponse>('/api/projects/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
        signal: lifetime.signal,
      })
    } catch (error) {
      if (!current(token, id) || epoch !== streamEpoch || request !== resolving) throw cancelled()
      if (error instanceof ApiError && serviceCodes.includes(error.code)) showRouteError(error)
      throw error
    }
    if (!current(token, id) || epoch !== streamEpoch || request !== resolving) throw cancelled()
    if (!result.project_id || ('project_id' in target && result.project_id !== target.project_id))
      throw new Error('项目不匹配')
    if (result.project_id !== id) pushProjectUrl(result.project_id)
  }

  async function rescanProject() {
    const token = generation,
      id = projectId,
      epoch = streamEpoch
    const { seq } = await projectRequest<{ seq: number }>('/api/projects/rescan', { method: 'POST' })
    if (!current(token, id) || epoch !== streamEpoch) return
    if (seq == null || view.snapshot?.seq == null || view.snapshot.seq < seq) await hydrate()
  }

  async function saveRequest(body: Partial<AiRequest>, previous?: AiRequest) {
    const token = generation,
      project = projectId,
      epoch = streamEpoch,
      before = view.snapshot?.requests
    const id = previous?.id
    const path = id ? `/api/requests/${encodeURIComponent(id)}` : '/api/requests'
    const { requests, request } = await projectRequest<{ requests: AiRequest[]; request: AiRequest }>(path, {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, expected_revision: previous?.revision ?? undefined }),
    })
    const prev = view.snapshot
    if (!current(token, project) || epoch !== streamEpoch || !prev) throw cancelled()
    if (prev.requests === before) patch({ snapshot: { ...prev, requests } })
    else {
      const existing = prev.requests.find((r) => r.id === request.id)
      if (!existing || (existing.revision ?? 0) < (request.revision ?? 0)) {
        patch({
          snapshot: { ...prev, requests: [request, ...prev.requests.filter((r) => r.id !== request.id)] },
        })
      }
    }
    return request
  }

  async function deleteRun(runId: string) {
    const token = generation,
      id = projectId,
      epoch = streamEpoch
    await projectRequest(`/api/runs/${encodeURIComponent(runId)}`, { method: 'DELETE' })
    const prev = view.snapshot
    if (!current(token, id) || epoch !== streamEpoch || !prev) throw cancelled()
    patch({ snapshot: { ...prev, runs: prev.runs?.filter((r) => r.id !== runId) } })
  }

  return {
    start,
    transport,
    get projectId() {
      return projectId
    },
    actions: {
      switchProject,
      rescanProject,
      saveRequest,
      deleteRun,
      projectRequest,
      dismissNotice: () => {
        if (!lifetime.signal.aborted) patch({ notice: undefined })
      },
    },
  }
}

export function useBoards(
  routeProjectId: string | null,
  onResolvedDefault: (id: string) => void,
  transport: Transport = defaultTransport,
) {
  const [view, render] = useState(initial)
  const [session, setSession] = useState(() => createSession(routeProjectId, transport, render))
  const resolve = useRef(onResolvedDefault)
  useLayoutEffect(() => {
    resolve.current = onResolvedDefault
  }, [onResolvedDefault])
  const retry = () => {
    render(initial)
    setSession(createSession(routeProjectId, transport, render))
  }
  useLayoutEffect(() => {
    // replaceState promotes the default session in place: no second GET or WS.
    if (session.projectId !== routeProjectId || session.transport !== transport) retry()
  }, [routeProjectId, transport, session])
  useLayoutEffect(() => session.start((id) => resolve.current(id)), [session])
  const visible = session.projectId === routeProjectId || routeProjectId === null ? view : initial
  const projects = useProjectList(!!(visible.routeError || visible.failed), transport)
  return {
    ...visible,
    ...session.actions,
    retry,
    transport,
    projects: projects ?? visible.snapshot?.projects,
  }
}
