import type { BoardsStore, PipelineBoard, PipelineNode } from './pipeline'

export interface Rollup {
  child: PipelineBoard
  nodeCount: number
  boardCount: number
  blocked: number
  active: { board: PipelineBoard; node: PipelineNode }[]
}

export function hierarchy(boards: BoardsStore['boards'] = {}) {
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
      const summary: Rollup = { child, nodeCount: 0, boardCount: 0, blocked: 0, active: [] }
      const visited = new Set(ancestors)
      const pending = [child]
      while (pending.length) {
        const board = pending.pop()!
        if (visited.has(board)) continue
        visited.add(board)
        summary.boardCount++
        summary.nodeCount += board.nodes.length
        for (const node of board.nodes) {
          const blocked = node.status === 'blocked' || !!node.detail.blocker?.trim()
          if (blocked) summary.blocked++
          if (blocked || node.status === 'in_progress' || node.assignee?.trim()) {
            summary.active.push({ board, node })
          }
          const next = children.get(node)
          if (next) pending.push(next)
        }
      }
      cache.set(child, summary)
      results.set(owner.id, summary)
    }
    return results
  }

  return { byId, roots, trail, rollups }
}
