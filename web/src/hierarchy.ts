import type { LiveAgentEvent, PipelineBoard, PipelineNode, SearchHit, SnapshotPayload } from './pipeline'

export type Hierarchy = ReturnType<typeof hierarchy>
export type Navigate = (boardId: string, nodeId?: string, hit?: SearchHit) => void
export type Signal = '编辑中' | '未提交改动' | '定位失效' | '待核对' | '有备忘'
export function latestEdit(events?: LiveAgentEvent[]) {
  return events?.find((e) => e.is_live && (e.action === 'edit' || e.action === 'write'))
}

export function hierarchy(snapshot: SnapshotPayload) {
  const { boards, node_freshness, live_activity } = snapshot
  const all = Object.values(boards)
  const parents = new Map<PipelineBoard, PipelineBoard>()
  const children = new Map<PipelineNode, PipelineBoard>()
  const signals = new Map<PipelineNode | PipelineBoard, Set<Signal>>()
  const upstream = new Map<PipelineBoard, PipelineNode[]>()
  const issues: { board: PipelineBoard; node: PipelineNode; state: 'missing' | 'stale' }[] = []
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
  const roots = all
    .filter((b) => b.board_id === 'live' || !parents.has(b))
    .sort((a, b) => Number(b.board_id === 'live') - Number(a.board_id === 'live'))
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
  for (const b of all)
    for (const n of b.nodes) {
      const key = `${b.board_id}:${n.id}`
      const state = node_freshness[key]?.state
      const match = live_activity?.node_matches?.[key]
      if (latestEdit(match?.live_events)) mark(n, '编辑中')
      if (match?.dirty_files?.length) mark(n, '未提交改动')
      if (n.human_notes?.some((note) => !note.resolved)) mark(n, '有备忘')
      if (state === 'missing' || state === 'stale') {
        issues.push({ board: b, node: n, state })
        mark(n, state === 'missing' ? '定位失效' : '待核对')
      }
    }
  function trail(b?: PipelineBoard) {
    const path: PipelineBoard[] = []
    while (b && !path.includes(b)) {
      path.unshift(b)
      if (b.board_id === 'live') break
      b = parents.get(b)
    }
    return path
  }
  return { roots, children, trail, signals, issues, snapshot }
}
