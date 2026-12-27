import type { SnapshotPayload } from './pipeline'
import type { BoardMessage } from './transport'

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
        nodes: board.nodes.map((n) => {
          const anchors = n.anchors?.length ? n.anchors : legacyAnchors(n.module_path ?? '')
          return {
            ...n,
            anchors,
          }
        }),
      },
    ]),
  )
}

function snapshotOf(data: Partial<SnapshotPayload>): SnapshotPayload {
  return {
    version: 1,
    instance_id: data.instance_id,
    stream_id: data.stream_id,
    seq: data.seq,
    index_state: data.index_state,
    requests: data.requests ?? [],
    runs: data.runs ?? [],
    mcp_connected: data.mcp_connected ?? false,
    mcp_clients: data.mcp_clients ?? [],
    project_id: data.project_id!,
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

function applyUpdate(prev: SnapshotPayload, message: BoardMessage): SnapshotPayload {
  if (message.project_id && message.project_id !== prev.project_id) return prev
  const boards = message.boards ?? (message.board ? { [message.board.board_id]: message.board } : null)
  return {
    ...prev,
    seq: message.seq,
    index_state: message.index_state ?? prev.index_state,
    requests: message.requests ?? prev.requests,
    runs: message.runs ?? prev.runs ?? [],
    mcp_clients: message.mcp_clients ?? prev.mcp_clients,
    mcp_connected: message.mcp_connected ?? prev.mcp_connected,
    boards: message.boards
      ? normalize(message.boards)
      : boards
        ? { ...prev.boards, ...normalize(boards) }
        : prev.boards,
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

type Clock = Pick<SnapshotPayload, 'instance_id' | 'stream_id' | 'seq'>
export const sameStream = (a: Clock, b: Clock) =>
  a.instance_id === b.instance_id && a.stream_id === b.stream_id

// An entirely unversioned legacy stream is allowed, never a partial clock.
function validClock(m: Clock) {
  if (m.instance_id === undefined && m.stream_id === undefined && m.seq === undefined) return true
  return !!m.instance_id && !!m.stream_id && Number.isSafeInteger(m.seq) && m.seq! >= 0
}

export function mergeFrame(
  prev: SnapshotPayload | undefined,
  frame: BoardMessage,
): SnapshotPayload | 'gap' | 'confirmed' | undefined {
  if (!validClock(frame) || (prev && prev.project_id !== frame.project_id)) return
  if (prev && sameStream(prev, frame) && frame.seq != null && frame.seq <= prev.seq!) {
    return frame.type === 'snapshot' && frame.boards ? 'confirmed' : undefined
  }
  if (frame.type === 'snapshot') {
    if (frame.boards && (prev?.seq == null || frame.seq != null)) return snapshotOf(frame)
    return
  }
  if (!prev || !sameStream(prev, frame)) return
  if (!['board_updated', 'activity_updated', 'runs_updated', 'requests_updated'].includes(frame.type)) return
  if (frame.seq != null && frame.seq !== prev.seq! + 1) return 'gap'
  return applyUpdate(prev, frame)
}
