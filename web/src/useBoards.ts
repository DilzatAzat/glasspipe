import { useEffect, useState } from 'react'
import type { BoardsStore, LiveActivity, PipelineBoard, Snapshot } from './pipeline'

export const api = (import.meta.env.VITE_API_URL || 'http://localhost:3100').replace(/\/+$/, '').replace(/\/api\/boards$/, '')
const snapshotUrl = `${api}/api/boards`
const socketUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:3100/ws'

type SocketMessage =
  | (Snapshot & { type: 'snapshot' | 'board_updated' })
  | { type: 'activity_updated'; activity: LiveActivity | null; project_name: string; timestamp: string }
  | { type: 'pong' }

export type Connection = 'connected' | 'reconnecting' | 'disconnected'

export function useBoards() {
  const [snapshot, setSnapshot] = useState<Partial<Snapshot>>({})
  const [connection, setConnection] = useState<Connection>('reconnecting')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let socket: WebSocket | undefined
    let attempt = 0
    let retry: number | undefined
    let heartbeat: number | undefined
    let deadline: number | undefined
    let activityRevision = 0
    let request: AbortController | undefined

    async function hydrate() {
      // An incoming WS snapshot cancels this read, even during response parsing.
      request?.abort()
      const revision = activityRevision
      const controller = new AbortController()
      request = controller
      const timeout = window.setTimeout(() => controller.abort(), 8000)
      try {
        const res = await fetch(snapshotUrl, { signal: controller.signal, cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data: BoardsStore & Snapshot = await res.json()
        if (data.version !== 1 || !data.boards) throw new Error('Invalid snapshot')
        if (request !== controller) return
        // A watcher event may have arrived before the first boards response.
        const newerActivity = revision !== activityRevision
        setSnapshot(previous => newerActivity ? { ...data, live_activity: previous.live_activity } : data)
      } catch {
        if (request === controller) setFailed(true)
      } finally {
        clearTimeout(timeout)
      }
    }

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
        } else if (message?.type === 'activity_updated') {
          activityRevision++
          setSnapshot(previous => ({ ...previous, project_name: message.project_name, live_activity: message.activity }))
        } else if ((message?.type === 'snapshot' || message?.type === 'board_updated') && message.boards) {
          attempt = 0
          request?.abort()
          request = undefined
          // Both message types contain the entire store, including newly created boards.
          setSnapshot(previous => ({
            boards: message.boards,
            live_activity: 'live_activity' in message || (message.project_name && message.project_name !== previous.project_name)
              ? message.live_activity : previous.live_activity,
            project_name: message.project_name ?? previous.project_name,
          }))
        }
      }
    }

    connect()
    window.addEventListener('online', connect)
    window.addEventListener('offline', reconnect)
    return () => {
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', reconnect)
      request?.abort()
      request = undefined
      disconnect()
    }
  }, [])

  // Notes also work while WS is reconnecting. Do not replace unrelated node
  // or watcher fields with an older REST response after a concurrent push.
  function receiveNotes(board: PipelineBoard, nodeId: string) {
    const changed = board.nodes.find(node => node.id === nodeId)
    if (!changed) return
    setSnapshot(previous => {
      const current = previous.boards?.[board.board_id]
      if (!current || Date.parse(current.updated_at) > Date.parse(board.updated_at)) return previous
      const nodes = current.nodes.map(node => node.id !== nodeId ? node : {
        ...node, human_notes: changed.human_notes, updated_at: changed.updated_at,
      })
      return { ...previous, boards: { ...previous.boards, [board.board_id]: { ...current, nodes, updated_at: board.updated_at } } }
    })
  }

  return {
    receiveNotes,
    boards: snapshot.boards,
    activity: snapshot.live_activity,
    projectName: snapshot.project_name ?? snapshot.live_activity?.project_name,
    connection, failed,
  }
}
