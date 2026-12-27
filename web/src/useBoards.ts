import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiRequest, HarnessRun, LiveActivity, PipelineBoard, SnapshotPayload } from './pipeline'

export const api = (import.meta.env.VITE_API_URL || 'http://localhost:3100')
  .replace(/\/+$/, '')
  .replace(/\/api\/boards$/, '')
const socketUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:3100/ws'

type SocketMessage = Partial<SnapshotPayload> & {
  type: 'snapshot' | 'activity_updated' | 'board_updated' | 'requests_updated' | 'runs_updated' | 'pong'
  timestamp?: string
  activity?: LiveActivity | null
  board?: PipelineBoard
}
export type Connection = 'connected' | 'reconnecting' | 'disconnected'
export type ProjectTarget = { project_id?: string; project_dir?: string }
export type BoardActions = ReturnType<typeof useBoards>

export const switchedMessage = '项目已切换，请在最新项目中重新确认操作。'

async function requestJSON<T>(
  path: string,
  init?: RequestInit,
  onConflict?: (switched: boolean) => void,
): Promise<T> {
  const response = await fetch(api + path, { cache: 'no-store', ...init })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (response.status === 409 && onConflict) {
      // Queue conflicts and a project switch share the same HTTP status.
      const switched =
        !path.startsWith('/api/requests') || !body?.error || body.error === 'Active project changed'
      onConflict(switched)
      if (switched) throw new Error(switchedMessage)
      throw new Error(
        init?.method === 'POST' ? '待办已满，请先处理未完成的要求。' : '待办已更新，请查看最新状态后再操作。',
      )
    }
    throw new Error(body?.error || `请求失败 (${response.status})`)
  }
  return response.json()
}

// Only legacy snapshots without structured anchors need module_path parsing.
function legacyAnchors(modulePath = '') {
  const paths = modulePath.split(/[+,]/).map((path) =>
    path
      .trim()
      .replace(/\\/g, '/')
      .replace(/\s*[（(][^()（）]*[)）]$/, '')
      .replace(/#.*$/, '')
      .replace(/:\d+(:\d+)?$/, '')
      .replace(/^(\.\/)+/, '')
      .replace(/^\/+|\/+$/g, '')
      .trim(),
  )
  return [...new Set(paths)].filter((p) => p && !['.', '*', '**'].includes(p)).map((path) => ({ path }))
}

function normalize(boards: SnapshotPayload['boards']) {
  return Object.fromEntries(
    Object.entries(boards).map(([id, board]) => [
      id,
      {
        ...board,
        view_mode:
          board.view_mode ?? (board.dimension === 'journey' || id === 'journey' ? 'tree' : 'architecture'),
        edges: board.edges ?? [],
        nodes: board.nodes.map((n, index) => {
          const anchors = n.anchors?.length ? n.anchors : legacyAnchors(n.module_path ?? '')
          return {
            ...n,
            position: n.position ?? { x: 0, y: index * 200 },
            anchors,
            module_path: n.module_path || anchors.map((a) => a.path).join(' + '),
          }
        }),
      },
    ]),
  )
}

function snapshotOf(data: Partial<SnapshotPayload>): SnapshotPayload {
  return {
    version: 1,
    requests: data.requests ?? [],
    runs: data.runs ?? [],
    mcp_connected: data.mcp_connected ?? false,
    mcp_clients: data.mcp_clients ?? [],
    project_id: data.project_id ?? data.project_dir ?? data.project_name ?? '',
    project_name: data.project_name ?? '当前项目',
    project_dir: data.project_dir ?? null,
    projects: data.projects ?? [],
    is_demo: data.is_demo ?? false,
    head_commit: data.head_commit ?? null,
    boards: normalize(data.boards ?? {}),
    node_freshness: data.node_freshness ?? {},
    cold_start: data.cold_start ?? null,
    live_activity: data.live_activity ?? null,
  }
}

// Reject stale payloads as a unit: projects, freshness and matches describe the same boards.
function olderBoards(prev: SnapshotPayload, incoming: SnapshotPayload['boards']) {
  return Object.entries(incoming).some(
    ([id, b]) => Date.parse(prev.boards[id]?.updated_at) > Date.parse(b.updated_at),
  )
}

function replaceSnapshot(prev: SnapshotPayload | undefined, next: SnapshotPayload) {
  return prev?.project_id === next.project_id && olderBoards(prev, next.boards) ? prev : next
}

function applyUpdate(prev: SnapshotPayload, message: SocketMessage): SnapshotPayload {
  if (message.project_id && message.project_id !== prev.project_id) return prev
  const boards =
    message.boards ?? (message.board ? { ...prev.boards, [message.board.board_id]: message.board } : null)
  if (boards && olderBoards(prev, boards)) return prev
  if (
    message.activity &&
    prev.live_activity &&
    Date.parse(message.activity.scanned_at) < Date.parse(prev.live_activity.scanned_at)
  )
    return prev
  return {
    ...prev,
    requests: message.requests ?? prev.requests,
    runs: message.runs ?? prev.runs ?? [],
    mcp_clients: message.mcp_clients ?? prev.mcp_clients,
    mcp_connected: message.mcp_connected ?? prev.mcp_connected,
    boards: boards ? normalize(boards) : prev.boards,
    projects: message.projects ?? prev.projects,
    head_commit: message.head_commit === undefined ? prev.head_commit : message.head_commit,
    node_freshness: message.node_freshness ?? prev.node_freshness,
    live_activity:
      message.activity !== undefined
        ? message.activity
        : message.live_activity !== undefined
          ? message.live_activity
          : prev.live_activity,
  }
}

export function useBoards() {
  const [snapshot, setSnapshot] = useState<SnapshotPayload>()
  const [connection, setConnection] = useState<Connection>('reconnecting')
  const [failed, setFailed] = useState(false)
  const [projectChanged, setProjectChanged] = useState(false)
  const generation = useRef(0)
  const conflictRefresh = useRef<Promise<void> | undefined>(undefined)
  const pendingRead = useRef<AbortController | undefined>(undefined)
  const reload = useRef<() => Promise<void>>(async () => {})

  // Bind the originating workspace, not whichever project is active when a write finishes.
  const projectId = snapshot?.project_id
  const projectRequest = useCallback(
    <T>(path: string, init?: RequestInit) => {
      if (!projectId) throw new Error('尚未加载项目')
      const url = new URL(path, window.location.origin)
      url.searchParams.set('project_id', projectId)
      return requestJSON<T>(url.pathname + url.search, init, (switched) => {
        if (switched) setProjectChanged(true)
        // Never replay a rejected mutation against the newly active project.
        conflictRefresh.current ??= reload.current().finally(() => {
          conflictRefresh.current = undefined
        })
      })
    },
    [projectId],
  )

  useEffect(() => {
    let socket: WebSocket | undefined
    let attempt = 0
    let retry: number | undefined
    let heartbeat: number | undefined
    let deadline: number | undefined
    // Replay pushes that arrive while the REST fallback is in flight. In
    // particular, a reconnect must not restore an obsolete project or overlay.
    let updates: SocketMessage[] = []

    async function hydrate() {
      pendingRead.current?.abort()
      const controller = new AbortController()
      pendingRead.current = controller
      updates = []
      const timeout = window.setTimeout(() => controller.abort(), 8000)
      try {
        const data = await requestJSON<SnapshotPayload>('/api/boards', { signal: controller.signal })
        if (!data.boards) throw new Error('无效的快照')
        if (pendingRead.current !== controller) return
        const next = updates.reduce(applyUpdate, snapshotOf(data))
        setSnapshot((prev) => replaceSnapshot(prev, next))
        setFailed(false)
      } catch {
        if (pendingRead.current === controller) setFailed(true)
      } finally {
        clearTimeout(timeout)
        if (pendingRead.current === controller) pendingRead.current = undefined
      }
    }
    reload.current = hydrate

    function disconnect() {
      clearInterval(heartbeat)
      clearTimeout(deadline)
      clearTimeout(retry)
      if (socket) {
        socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null
        socket.close()
        socket = undefined
      }
    }

    function reconnect() {
      disconnect()
      const online = navigator.onLine
      setConnection(online ? 'reconnecting' : 'disconnected')
      if (online) {
        retry = window.setTimeout(connect, Math.min(1000 * 2 ** attempt++, 30000))
      }
    }

    function connect() {
      disconnect()
      setConnection(navigator.onLine ? 'reconnecting' : 'disconnected')
      void hydrate()
      if (!navigator.onLine) return
      try {
        socket = new WebSocket(socketUrl)
      } catch {
        reconnect()
        return
      }
      deadline = window.setTimeout(reconnect, 10000)
      socket.onclose = socket.onerror = reconnect
      socket.onopen = () => {
        clearTimeout(deadline)
        setConnection('connected')
        heartbeat = window.setInterval(() => {
          if (socket?.readyState !== WebSocket.OPEN) return
          socket.send(JSON.stringify({ type: 'ping' }))
          deadline = window.setTimeout(reconnect, 8000)
        }, 15000)
      }
      // A delayed delta for a different project must not advance this project's clock.
      let lastSnapshot = 0
      const lastPush = new Map<string, number>()
      socket.onmessage = ({ data }) => {
        let message: SocketMessage
        try {
          message = JSON.parse(data)
        } catch {
          return
        }
        if (message?.type === 'pong') {
          clearTimeout(deadline)
          attempt = 0
          return
        }
        if (
          !message ||
          !['snapshot', 'board_updated', 'activity_updated', 'requests_updated', 'runs_updated'].includes(
            message.type,
          )
        )
          return
        const sent = Date.parse(message.timestamp ?? '')
        const id = message.project_id ?? ''
        if (sent < lastSnapshot || sent < (lastPush.get(id) ?? 0)) return
        if (Number.isFinite(sent)) lastPush.set(id, sent)
        if (message.type === 'snapshot' && message.boards) {
          if (Number.isFinite(sent)) lastSnapshot = sent
          attempt = 0
          generation.current++
          pendingRead.current?.abort()
          pendingRead.current = undefined
          setFailed(false)
          const next = snapshotOf(message)
          setSnapshot((prev) => replaceSnapshot(prev, next))
        } else {
          if (pendingRead.current) updates.push(message)
          setSnapshot((prev) => prev && applyUpdate(prev, message))
        }
      }
    }

    connect()
    window.addEventListener('online', connect)
    window.addEventListener('offline', reconnect)
    return () => {
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', reconnect)
      pendingRead.current?.abort()
      pendingRead.current = undefined
      disconnect()
    }
  }, [])

  async function switchProject(target: ProjectTarget) {
    const token = ++generation.current
    const data = await requestJSON<SnapshotPayload>('/api/projects/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(target),
    })
    // A broadcast can arrive before the POST resolves, including a later switch by another client.
    if (generation.current === token) {
      pendingRead.current?.abort()
      pendingRead.current = undefined
      const next = snapshotOf(data)
      setSnapshot((prev) => replaceSnapshot(prev, next))
    }
  }

  async function rescanProject() {
    const token = generation.current
    await projectRequest('/api/projects/rescan', { method: 'POST' })
    // The snapshot is broadcast before the HTTP response, but can arrive just after it.
    if (connection === 'connected' && generation.current === token) {
      await new Promise((resolve) => window.setTimeout(resolve, 350))
    }
    if (generation.current === token) await reload.current()
  }

  async function saveRequest(body: Partial<AiRequest>, previous?: AiRequest) {
    const id = previous?.id
    const path = id ? `/api/requests/${encodeURIComponent(id)}` : '/api/requests'
    const { requests, request } = await projectRequest<{ requests: AiRequest[]; request: AiRequest }>(path, {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, expected_revision: previous?.revision ?? undefined }),
    })
    // Do not roll back a claim/review pushed while this HTTP write was in flight.
    setSnapshot((prev) => {
      if (!prev || prev.project_id !== projectId) return prev
      if (prev.requests === snapshot?.requests) return { ...prev, requests }
      const current = prev.requests.find((r) => r.id === request.id)
      if (
        current &&
        (current.revision != null && request.revision != null
          ? current.revision >= request.revision
          : Date.parse(current.updated_at) >= Date.parse(request.updated_at))
      )
        return prev
      return {
        ...prev,
        requests: [request, ...prev.requests.filter((r) => r.id !== request.id)],
      }
    })
    return request
  }

  async function deleteRun(runId: string) {
    const { runs } = await projectRequest<{ deleted: true; runs?: HarnessRun[] }>(
      `/api/runs/${encodeURIComponent(runId)}`,
      { method: 'DELETE' },
    )
    setSnapshot((prev) => {
      if (!prev || prev.project_id !== projectId) return prev
      return { ...prev, runs: runs ?? (prev.runs ?? []).filter((r) => r.id !== runId) }
    })
  }

  return {
    snapshot,
    projectRequest,
    projectChanged,
    dismissChange: () => setProjectChanged(false),
    connection,
    failed,
    switchProject,
    rescanProject,
    saveRequest,
    deleteRun,
  }
}
