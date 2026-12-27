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
export type Signal = '近期编辑' | '待确认' | '处理中'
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
    return { kind: 'node', matched_field: 'request', snippet: request.id, request_id: request.id }
  return {
    kind: 'error_case',
    matched_field: 'error_case',
    request_id: request.id,
    snippet: message,
    anchor: { path: request.anchors?.[0]?.path || '', text: message },
  }
}
export function hierarchy(snapshot: SnapshotPayload) {
  const { boards, requests, live_activity } = snapshot
  const all = Object.values(boards)
  const parents = new Map<PipelineBoard, PipelineBoard>()
  const children = new Map<PipelineNode, PipelineBoard>()
  const signals = new Map<PipelineNode | PipelineBoard, Set<Signal>>()
  const upstream = new Map<PipelineBoard, PipelineNode[]>()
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
        upstream.set(child, [...(upstream.get(child) ?? []), n])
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
  const owner = new Map<PipelineNode, PipelineBoard>()
  for (const b of all) for (const n of b.nodes) owner.set(n, b)
  function mark(item: PipelineNode | PipelineBoard, signal: Signal) {
    const set = signals.get(item) ?? new Set<Signal>()
    if (set.has(signal)) return
    set.add(signal)
    signals.set(item, set)
    if ('board_id' in item) upstream.get(item)?.forEach((n) => mark(n, signal))
    else mark(owner.get(item)!, signal)
  }
  const edits: { board: PipelineBoard; node: PipelineNode; event: LiveAgentEvent }[] = []
  const shared = new Map<string, number>()
  for (const b of all)
    for (const n of b.nodes) {
      const event = latestEdit(live_activity?.node_matches?.[`${b.board_id}:${n.id}`]?.live_events)
      if (event) {
        edits.push({ board: b, node: n, event })
        shared.set(event.id, (shared.get(event.id) || 0) + 1)
      }
      for (const r of requests)
        if (r.board_id === b.board_id && r.node_id === n.id) {
          if (r.state === 'review') mark(n, '待确认')
          if (r.state === 'claimed') mark(n, '处理中')
        }
    }
  edits.sort((a, b) => Date.parse(b.event.timestamp) - Date.parse(a.event.timestamp))
  for (const { event, node, board } of edits) mark(shared.get(event.id)! > 1 ? board : node, '近期编辑')
  function trail(b?: PipelineBoard) {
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
  // Only recommend a chain of reachable, actually linked steps, never siblings in array order.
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
  return {
    roots,
    journeyRoot,
    archRoot,
    home,
    isJourney,
    children,
    trail,
    signals,
    snapshot,
    edits,
    shared,
    ownerOf,
    tour,
  }
}
