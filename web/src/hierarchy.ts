import type { BoardsStore, LiveActivity, LiveAgentEvent, NodeLiveActivity, PipelineBoard, PipelineNode } from './pipeline'

export interface Rollup {
  child: PipelineBoard
  nodeCount: number
  boardCount: number
  blocked: number
  dirty: Set<string>
  recent: Set<string>
  notes: number
  touched: number
  latest?: LiveAgentEvent
  active: { board: PipelineBoard; node: PipelineNode; match?: NodeLiveActivity }[]
}

export function unresolved(node: PipelineNode) {
  return node.human_notes?.filter(note => !note.resolved).length ?? 0
}

export function latestLive(events?: LiveAgentEvent[], latest?: LiveAgentEvent) {
  for (const event of events ?? []) {
    if (event.is_live && (!latest || Date.parse(event.timestamp) > Date.parse(latest.timestamp))) latest = event
  }
  return latest
}

export function touched(match?: NodeLiveActivity) {
  return !!(match?.is_actively_touched || match?.dirty_files.length || latestLive(match?.live_events))
}

function blocked(node: PipelineNode) {
  return node.status === 'blocked' || !!node.detail.blocker?.trim()
}

function active(node: PipelineNode) {
  return blocked(node) || node.status === 'in_progress' || !!node.assignee?.trim()
}

const labels = { recent: '近期变更', active: 'Agent 活跃', dirty: '实时改动', blocked: '存在卡点' }
const priorities = { recent: 1, active: 2, dirty: 3, blocked: 4 }
type Signal = keyof typeof priorities

export type Hierarchy = ReturnType<typeof hierarchy>

export function hierarchy(boards: BoardsStore['boards'] = {}, activity?: LiveActivity | null) {
  const all = Object.values(boards)
  const byId = new Map(all.map(board => [board.board_id, board]))
  const parents = new Map<PipelineBoard, PipelineBoard>()
  const children = new Map<PipelineNode, PipelineBoard>()

  // Explicit parent metadata wins over inferred links (including shared boards).
  for (const board of all) {
    const parent = board.parent_board_id && byId.get(board.parent_board_id)
    if (!parent || parent === board) continue
    parents.set(board, parent)
    const owner = parent.nodes.find(node => node.id === board.parent_node_id)
    if (owner && !owner.child_board_id) children.set(owner, board)
  }
  for (const board of all) {
    for (const node of board.nodes) {
      const child = node.child_board_id && byId.get(node.child_board_id)
      if (!child || child === board) continue
      children.set(node, child)
      if (!parents.has(child)) parents.set(child, board)
    }
  }
  const roots = all.filter(board => board.board_id === 'live' || !parents.has(board))
    .sort((a, b) => Number(b.board_id === 'live') - Number(a.board_id === 'live'))

  // Propagate the strongest signal along every incoming link, including shared
  // subgraphs. Each entry can only increase four times, even in a cycle.
  const matches = new Map<PipelineNode, NodeLiveActivity>()
  type Entry = PipelineBoard | PipelineNode
  const owners = new Map<Entry, Entry[]>()
  const signals = new Map<Entry, Signal>()
  const pending: Entry[] = []
  function link(child: Entry, parent: Entry) {
    if (!owners.has(child)) owners.set(child, [])
    owners.get(child)!.push(parent)
  }
  function mark(entry: Entry, signal: Signal) {
    const previous = signals.get(entry)
    if (previous && priorities[previous] >= priorities[signal]) return
    signals.set(entry, signal)
    pending.push(entry)
  }
  const unowned = new Map<PipelineBoard, PipelineBoard[]>()
  for (const board of all) {
    for (const node of board.nodes) {
      link(node, board)
      const child = children.get(node)
      if (child) link(child, node)
      const match = activity?.node_matches[`${board.board_id}:${node.id}`]
      if (match) matches.set(node, match)
      if (blocked(node)) mark(node, 'blocked')
      else if (touched(match)) mark(node, 'dirty')
      else if (active(node)) mark(node, 'active')
      else if (match?.recent_files.length) mark(node, 'recent')
    }
  }
  // A parent_board_id alone can locate a board, but not an owning card.
  for (const [board, parent] of parents) {
    if (parent.nodes.some(node => children.get(node) === board)) continue
    if (!unowned.has(parent)) unowned.set(parent, [])
    unowned.get(parent)!.push(board)
    link(board, parent)
  }
  while (pending.length) {
    const entry = pending.pop()!
    for (const owner of owners.get(entry) ?? []) mark(owner, signals.get(entry)!)
  }
  function signal(entry: Entry) {
    const type = signals.get(entry)
    return type && { type, label: labels[type] }
  }

  function trail(board: PipelineBoard | undefined) {
    const path: PipelineBoard[] = []
    const visited = new Set<PipelineBoard>()
    while (board && !visited.has(board)) {
      path.push(board)
      visited.add(board)
      if (board.board_id === 'live') break
      board = parents.get(board)
    }
    return path.reverse()
  }

  // Iterative DFS avoids a JS call-stack limit and counts shared descendants once
  // per branch. Never follow a back-link into a board above the current card.
  function rollups(path: PipelineBoard[]) {
    const results = new Map<string, Rollup>()
    const cache = new Map<PipelineBoard, Rollup>()
    const ancestors = new Set(path)
    for (const owner of path.at(-1)?.nodes ?? []) {
      const child = children.get(owner)
      if (!child || ancestors.has(child)) continue
      const cached = cache.get(child)
      if (cached) {
        results.set(owner.id, cached)
        continue
      }
      const summary: Rollup = {
        child, nodeCount: 0, boardCount: 0, blocked: 0, active: [], dirty: new Set(), recent: new Set(), notes: 0, touched: 0,
      }
      const visited = new Set(ancestors)
      const pending = [child]
      while (pending.length) {
        const board = pending.pop()!
        if (visited.has(board)) continue
        visited.add(board)
        for (const extra of unowned.get(board) ?? []) pending.push(extra)
        summary.boardCount++
        summary.nodeCount += board.nodes.length
        for (const node of board.nodes) {
          if (blocked(node)) summary.blocked++
          summary.notes += unresolved(node)
          const match = matches.get(node)
          const live = touched(match)
          if (live) {
            summary.touched++
            summary.latest = latestLive(match?.live_events, summary.latest)
          }
          if (active(node) || live) summary.active.push({ board, node, match })
          match?.dirty_files.forEach(file => summary.dirty.add(file))
          match?.recent_files.forEach(file => summary.recent.add(file))
          const next = children.get(node)
          if (next) pending.push(next)
        }
      }
      cache.set(child, summary)
      results.set(owner.id, summary)
    }
    return results
  }

  return { byId, roots, trail, rollups, children, unowned, matches, signal }
}
