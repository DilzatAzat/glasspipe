import type { PipelineBoard, PipelineEdge, PipelineNode } from './pipeline'

export const edgeNames = {
  branch: '分支',
  flow: '流转',
  merge: '汇入',
  call: '调用',
  contains: '包含',
  deploy: '部署',
}
export interface Lane {
  edge: PipelineEdge
  steps: Step[]
  link?: PipelineNode
  exit?: PipelineEdge
}
export interface Step {
  node: PipelineNode
  transition?: PipelineEdge
}
export interface Route {
  steps: Step[]
  lanes: Lane[]
  section: '入口' | '旁路' | '汇合' | '续接'
}

// Keep a fork's children together. Factor nested forks into their own linked
// sections so the available column width does not shrink with graph depth.
export function routes(board: PipelineBoard) {
  const nodes = new Map(board.nodes.map((node) => [node.id, node]))
  const incoming = new Map<string, PipelineEdge[]>()
  const outgoing = new Map<string, PipelineEdge[]>()
  for (const edge of board.edges) {
    if (!nodes.has(edge.source) || !nodes.has(edge.target)) continue
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge])
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge])
  }
  const exits = (n: PipelineNode) => outgoing.get(n.id) ?? []
  const merge = (n: PipelineNode) => (incoming.get(n.id)?.length ?? 0) > 1
  // Legacy maps have no guard edge kind. Only separate explicit guard/ignore
  // actions; keep the original incoming condition visible at both ends.
  const guard = (n: PipelineNode) => {
    if (merge(n) || n.kind === 'error') return false
    const labels =
      incoming
        .get(n.id)
        ?.map((e) => e.label)
        .join(' ') ?? ''
    return /旁路|(?:陈旧|过期|失效).*保护|静默(?:忽略|结束)|side[ -]?trigger/i.test(`${n.title} ${labels}`)
  }
  const roots = board.nodes.filter((n) => !incoming.has(n.id))
  const start =
    roots.find((n) => !guard(n) && exits(n).length) ?? roots.find((n) => !guard(n)) ?? roots[0] ?? board.nodes[0]
  const seen = new Set<PipelineNode>()
  const result: Route[] = []
  const queue: { node: PipelineNode; section: Route['section'] }[] = []

  function chain(node: PipelineNode): Step[] {
    const steps: Step[] = []
    let transition: PipelineEdge | undefined
    while (!seen.has(node)) {
      seen.add(node)
      steps.push({ node, transition })
      const edges = exits(node)
      if (edges.length !== 1) break
      transition = edges[0]
      const target = nodes.get(transition.target)!
      if (guard(target) || merge(target) || transition.kind === 'merge') break
      node = target
    }
    return steps
  }

  function consume(node: PipelineNode, section: Route['section']) {
    queue.push({ node, section })
    for (const item of queue) {
      if (seen.has(item.node)) continue
      const steps = chain(item.node)
      const lanes = exits(steps.at(-1)!.node).map((edge) => {
        const target = nodes.get(edge.target)!
        const join = merge(target) || edge.kind === 'merge'
        if (join || guard(target) || seen.has(target) || exits(target).length > 1) {
          queue.push({ node: target, section: join ? '汇合' : guard(target) ? '旁路' : '续接' })
          return { edge, steps: [], link: target }
        }
        const lane = chain(target)
        const end = lane.at(-1)!.node
        const [exit] = exits(end)
        if (exits(end).length === 1) {
          const link = nodes.get(exit.target)!
          queue.push({ node: link, section: guard(link) ? '旁路' : '汇合' })
          return { edge, steps: lane, link, exit }
        }
        if (exits(end).length > 1) {
          const transition = lane.pop()?.transition
          seen.delete(end)
          queue.push({ node: end, section: '续接' })
          return { edge, steps: lane, link: end, exit: transition }
        }
        return { edge, steps: lane }
      })
      result.push({ steps, lanes, section: item.section })
    }
    queue.length = 0
  }
  if (start) consume(start, '入口')
  for (const n of [...roots, ...board.nodes]) if (!seen.has(n)) consume(n, '旁路')
  // A short branch can reach a join before its longer sibling. Order sections
  // by their incoming links, not by discovery time. Keep cycles navigable.
  const sections = new Map(result.map((route) => [route.steps[0].node, route]))
  const pending = new Map<Route, number>()
  for (const route of result)
    for (const { link } of route.lanes) {
      const next = link && sections.get(link)
      if (next && next !== route) pending.set(next, (pending.get(next) ?? 0) + 1)
    }
  const ordered = result.filter((route) => !pending.has(route))
  for (const route of ordered)
    for (const { link } of route.lanes) {
      const next = link && sections.get(link)
      if (!next || next === route) continue
      const remaining = (pending.get(next) ?? 0) - 1
      pending.set(next, remaining)
      if (remaining === 0) ordered.push(next)
    }
  return { result: [...ordered, ...result.filter((route) => pending.get(route))], incoming, merge, guard }
}
