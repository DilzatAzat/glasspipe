import { useEffect, useRef, useState } from 'react'
import type { LiveActivity, NodeFreshness, PipelineBoard, SnapshotPayload } from './pipeline'

export const api = (import.meta.env.VITE_API_URL || 'http://localhost:3100')
  .replace(/\/+$/, '')
  .replace(/\/api\/boards$/, '')
const socketUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:3100/ws'

type SocketMessage = Partial<SnapshotPayload> & {
  type: 'snapshot' | 'activity_updated' | 'board_updated' | 'pong'
  activity?: LiveActivity | null
  board?: PipelineBoard
}
export type Connection = 'connected' | 'reconnecting' | 'disconnected'
export type ProjectTarget = { project_id?: string; project_dir?: string }
export type BoardActions = ReturnType<typeof useBoards>

export async function requestJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(api + path, { cache: 'no-store', ...init })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.error || `请求失败 (${response.status})`)
  }
  return response.json()
}

function normalize(boards: SnapshotPayload['boards']) {
  return Object.fromEntries(
    Object.entries(boards).map(([id, board]) => [
      id,
      {
        ...board,
        edges: board.edges ?? [],
        nodes: board.nodes.map((n, index) => {
          const anchors = n.anchors?.length
            ? n.anchors
            : (n.module_path ?? '')
                .split(/[+,]/)
                .map((path) =>
                  path
                    .trim()
                    .replace(/\s*[(（].*?[)）]$/, '')
                    .trim()
                    .replace(/(?:#L|:)\d+(?:-L?\d+)?$/, '')
                    .trim(),
                )
                .filter(Boolean)
                .map((path) => ({ path }))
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

function applyUpdate(prev: SnapshotPayload, message: SocketMessage): SnapshotPayload {
  if (message.project_id && message.project_id !== prev.project_id) return prev
  const boards =
    message.boards ?? (message.board ? { ...prev.boards, [message.board.board_id]: message.board } : null)
  return {
    ...prev,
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
  const generation = useRef(0)
  const pendingRead = useRef<AbortController | undefined>(undefined)
  const reload = useRef<() => Promise<void>>(async () => {})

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
        setSnapshot(updates.reduce(applyUpdate, snapshotOf(data)))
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
        } else if (message?.type === 'snapshot' && message.boards) {
          attempt = 0
          generation.current++
          pendingRead.current?.abort()
          pendingRead.current = undefined
          setFailed(false)
          setSnapshot(snapshotOf(message))
        } else if (message?.type === 'board_updated' || message?.type === 'activity_updated') {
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
      setSnapshot(snapshotOf(data))
    }
  }

  async function rescanProject() {
    await requestJSON('/api/projects/rescan', { method: 'POST' })
    await reload.current()
  }

  async function updateNode(boardId: string, nodeId: string, action: 'verify' | 'notes', text?: string) {
    const path = `/api/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/${action}`
    const { board, freshness } = await requestJSON<{ board: PipelineBoard; freshness?: NodeFreshness }>(path, {
      method: 'POST',
      ...(text && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }),
    })
    setSnapshot((prev) => {
      if (!prev || prev.project_id !== snapshot?.project_id) return prev
      const current = prev.boards[boardId]
      if (!current || Date.parse(current.updated_at) > Date.parse(board.updated_at)) return prev
      return {
        ...prev,
        boards: { ...prev.boards, ...normalize({ [boardId]: board }) },
        node_freshness: freshness
          ? { ...prev.node_freshness, [`${boardId}:${nodeId}`]: freshness }
          : prev.node_freshness,
      }
    })
  }
  return {
    snapshot,
    connection,
    failed,
    switchProject,
    rescanProject,
    verifyNode: (board: string, node: string) => updateNode(board, node, 'verify'),
    saveNote: (board: string, node: string, text: string) => updateNode(board, node, 'notes', text),
  }
}
