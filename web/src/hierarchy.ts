import { title, topology, planned } from './model'
import type {
  AiRequest,
  LiveAgentEvent,
  PipelineBoard,
  PipelineNode,
  SearchHit,
  SnapshotPayload,
} from './pipeline'

export type Hierarchy = ReturnType<typeof hierarchy>
export type Navigate = (boardId: string, nodeId?: string, hit?: SearchHit) => void
type Signal = '待确认' | '处理中'
export function latestEdit(events?: LiveAgentEvent[]) {
  return events?.find(
    (e) => e.is_live && ['edit', 'write'].includes(e.action) && Date.now() - Date.parse(e.timestamp) < 90000,
  )
}
export function requestHit(request: AiRequest, node: PipelineNode): SearchHit {
  const index = request.error_case_index
  const message = request.target_message || (index != null && node.error_cases?.[index]?.message)
  // Never fuzzy-match a removed message to a sibling when opening a review.
  if (!message || node.error_cases?.filter((c) => c.message === message).length !== 1)
    return {
      kind: 'node',
      matched_field: 'request',
      snippet: request.id,
      request_revision: request.revision,
      request_id: request.id,
    }
  return {
    kind: 'error_case',
    matched_field: 'error_case',
    request_revision: request.revision,
    request_id: request.id,
    snippet: message,
    anchor: { path: request.anchors?.[0]?.path || '', text: message },
  }
}
export function relations(boards: SnapshotPayload['boards']) {
  const all = Object.values(boards)
  const parents = new Map<PipelineBoard, PipelineBoard>()
  const children = new Map<PipelineNode, PipelineBoard>()
  for (const b of all) {
    const parent = b.parent_board_id && boards[b.parent_board_id]
    if (parent && parent !== b) {
      const owner = parent.nodes.find((n) => n.id === b.parent_node_id || n.child_board_id === b.board_id)
      if (owner) {
        parents.set(b, parent)
        children.set(owner, b)
      }
    }
  }
  for (const b of all) {
    for (const n of b.nodes) {
      const child = n.child_board_id ? boards[n.child_board_id] : children.get(n)
      if (child && child !== b) {
        children.set(n, child)
        if (!parents.has(child)) parents.set(child, b)
      }
    }
  }
  const roots = all.filter((b) => b.board_id === 'journey' || b.board_id === 'live' || !parents.has(b))
  const reachable = new Set<PipelineBoard>()
  function visit(b: PipelineBoard) {
    if (reachable.has(b)) return
    reachable.add(b)
    for (const n of b.nodes) {
      const child = children.get(n)
      if (child) visit(child)
    }
  }
  roots.forEach(visit)
  // Keep cyclic components reachable even if no board in that component is a root.
  for (const b of all)
    if (!reachable.has(b)) {
      roots.push(b)
      visit(b)
    }

  const isJourney = (b: PipelineBoard) => b.dimension === 'journey' || b.board_id === 'journey'
  const journeyRoot = roots.find((b) => b.board_id === 'journey') ?? roots.find(isJourney)
  const other = roots.filter((b) => !isJourney(b))
  const archRoot =
    other.find((b) => b.board_id === 'live') ?? other.find((b) => b.dimension === 'architecture') ?? other[0]
  const home = journeyRoot ?? archRoot
  // A board can be reached from both dimensions. Prefer a real path from the
  // requested root, falling back to the canonical parent chain for old maps.
  function trail(b?: PipelineBoard, preferred?: PipelineBoard) {
    if (b && preferred) {
      const paths = new Map([[preferred, [preferred]]])
      for (const [item, path] of paths) {
        if (item === b) return path
        for (const node of item.nodes) {
          const child = children.get(node)
          if (child && !paths.has(child)) paths.set(child, [...path, child])
        }
      }
    }
    const path: PipelineBoard[] = []
    while (b && !path.includes(b)) {
      path.unshift(b)
      if (roots.includes(b)) break
      b = parents.get(b)
    }
    return path
  }
  function ownerOf(b: PipelineBoard, child: PipelineBoard) {
    return b.nodes.find((n) => children.get(n) === child)
  }
  return { roots, journeyRoot, archRoot, home, isJourney, children, trail, ownerOf, all }
}
export function hierarchy(snapshot: SnapshotPayload, graph: ReturnType<typeof relations>, now: number) {
  const { all, trail, ownerOf } = graph
  // A shared child can have several unrelated parents. Mark the actual
  // request target only; the inbox owns the single project-wide count.
  const signals = new Map<string, Signal>()
  for (const request of snapshot.requests) {
    const key = `${request.board_id}:${request.node_id}`
    if (request.state === 'review') signals.set(key, '待确认')
    if (request.state === 'claimed' && !signals.has(key)) signals.set(key, '处理中')
  }
  const matches = new Map<
    string,
    { event: LiveAgentEvent; nodes: { board: PipelineBoard; node: PipelineNode }[] }
  >()
  for (const board of all)
    for (const node of board.nodes) {
      const key = `${board.board_id}:${node.id}`
      for (const event of snapshot.live_activity?.node_matches?.[key]?.live_events ?? []) {
        if (
          !event.is_live ||
          !['edit', 'write'].includes(event.action) ||
          !(Date.parse(event.timestamp) + 90000 > now)
        )
          continue
        if (!matches.has(event.id)) matches.set(event.id, { event, nodes: [] })
        const nodes = matches.get(event.id)!.nodes
        if (!nodes.some((m) => m.node === node)) nodes.push({ board, node })
      }
    }
  const edits = [...matches.values()].sort(
    (a, b) => Date.parse(b.event.timestamp) - Date.parse(a.event.timestamp),
  )
  // Only recommend a chain of reachable, actually linked steps.
  function tour(root: PipelineBoard) {
    const options = []
    for (const b of all) {
      if (b.view_mode !== 'tree') continue
      const chain = trail(b),
        t = topology(b)
      if (chain[0] !== root || !t.entry || !t.decision) continue
      const exits = t.next(t.decision).filter((e) => !t.next(e.target).length)
      if (!exits.length || exits.length !== t.next(t.decision).length) continue
      const steps: string[] = []
      let valid = true
      for (let i = 1; i < chain.length; i++) {
        const parent = chain[i - 1],
          via = ownerOf(parent, chain[i])
        if (!via || planned(snapshot, parent, via)) {
          valid = false
          break
        }
        if (parent.view_mode === 'tree') {
          const p = topology(parent),
            path = p.path(via.id)
          if (path[0] !== p.entry.id || path.some((id) => planned(snapshot, parent, p.nodes.get(id)!))) {
            valid = false
            break
          }
          for (const id of path) {
            const name = title(p.nodes.get(id)!)
            if (!steps.length || name.replace(/弹窗$|页面$/, '').trim() !== steps.at(-1)) steps.push(name)
          }
        }
      }
      if (!valid || b.nodes.some((n) => planned(snapshot, b, n))) continue
      steps.push(t.action)
      options.push({
        board: b,
        steps,
        count: exits.length,
        results: exits.filter((e) => ['outcome', 'error'].includes(t.nodes.get(e.target)!.kind || '')).length,
      })
    }
    return options.sort((a, b) => b.results - a.results || b.count - a.count)[0]
  }
  return { ...graph, snapshot, signals, edits, tour }
}
