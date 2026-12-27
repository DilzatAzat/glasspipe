import type { ApiErrorBody, LiveActivity, PipelineBoard, SnapshotPayload } from './pipeline'

export type BoardMessage = Partial<SnapshotPayload> & {
  type: 'snapshot' | 'activity_updated' | 'board_updated' | 'requests_updated' | 'runs_updated'
  activity?: LiveActivity | null
  board?: PipelineBoard
}

export interface Transport {
  readonly baseUrl: string
  request<T>(path: string, init?: RequestInit): Promise<T>
  subscribe(projectId: string, receive: (message: BoardMessage) => void, disconnected: () => void): () => void
  openSource?(path: string, line?: number): void
}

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
