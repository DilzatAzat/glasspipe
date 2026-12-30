import type {
  PipelineBoard as Board,
  PipelineEdge as Edge,
  PipelineNode as Step,
  SnapshotPayload,
} from './pipeline'

export function title(n: Step) {
  const text = n.short_title?.trim() || n.title.trim()
  const letters = Array.from(text)
  return letters.length > 24 ? letters.slice(0, 23).join('') + '…' : text
}
export function subtitle(n: Step) {
  return (n.spec?.responsibility || n.outcome || n.trigger || n.detail?.summary || n.layer || '').split(
    /[，、；。]/,
  )[0]
}
export function journeySubtitle(n: Step) {
  for (const field of [n.spec?.responsibility, n.outcome, n.trigger, n.detail?.summary]) {
    const first = field
      ?.trim()
      .split(/[。；！？;\n]|\.\s/)[0]
      .trim()
    if (!first || first === title(n)) continue
    // Keep a short complete clause, rather than wrapping long descriptions over the next row.
    const clause = first.split(/[，,]/)[0]
    return first.length > 18 && clause.length >= 7 ? clause : first
  }
  return ''
}

export function effectLabel(n: Step) {
  switch (n.state_effect) {
    case 'return':
      return `↺ 回到${n.return_target?.trim() || '首页'}`
    case 'inline':
      return '⟳ 原地生效'
    case 'silent':
      return '静默忽略'
  }
}
export function planned(s: SnapshotPayload, b: Board, n: Step) {
  return n.planned || s.node_freshness[`${b.board_id}:${n.id}`]?.state === 'planned'
}
/** Drift as the live-sync hook sees it (docs/CONTRACT.md §11.5): planned and unverified never count. */
export type Drift = 'missing' | 'stale'
export const DRIFT_LABELS: Record<Drift, string> = { missing: '源码缺失', stale: '源码已变' }
export const SYNC_PROMPT = '用 Glasspipe check_drift 并把看板同步到最新源码'
/**
 * The sync prompt plus the project it is about. `ui/message` and the clipboard carry plain text,
 * not a project-bound tool call: name the project so a chat in another workspace stops first.
 */
export function syncMessage(s: SnapshotPayload) {
  return [
    SYNC_PROMPT,
    `项目：「${s.project_name}」（project_id: ${JSON.stringify(s.project_id)}）。调用 check_drift / upsert_nodes 时都传这个 project_id；若当前工作区不是这个项目，先确认再改，不要写到其他项目的看板。`,
  ].join('\n')
}
export function drift(s: SnapshotPayload, b: Board, n: Step): { state: Drift; reason?: string } | undefined {
  if (s.is_demo || n.planned) return undefined
  const fresh = s.node_freshness[`${b.board_id}:${n.id}`]
  return fresh && (fresh.state === 'missing' || fresh.state === 'stale')
    ? { state: fresh.state, reason: fresh.reason }
    : undefined
}
export interface DriftSummary {
  missing: number
  stale: number
  /** First drifted node in board order, missing before stale. */
  first?: { board_id: string; node_id: string }
}
export function driftSummary(s: SnapshotPayload): DriftSummary {
  const out: DriftSummary = { missing: 0, stale: 0 }
  if (s.is_demo) return out
  let stale: DriftSummary['first']
  for (const b of Object.values(s.boards))
    for (const n of b.nodes) {
      const d = drift(s, b, n)?.state
      if (d === 'missing') {
        out.missing += 1
        out.first ??= { board_id: b.board_id, node_id: n.id }
      } else if (d === 'stale') {
        out.stale += 1
        stale ??= { board_id: b.board_id, node_id: n.id }
      }
    }
  out.first ??= stale
  return out
}
export const side = (e: Edge) => e.kind === 'guard'
export const dashed = (e: Edge) => side(e) || e.kind === 'deploy'
export const label = (e: Edge) => e.label || ''

// A spanning forest determines the initial path, never the number of rendered edges.
export function topology(board: Board) {
  const nodes = new Map(board.nodes.map((n) => [n.id, n]))
  const edges = board.edges.filter((e) => nodes.has(e.source) && nodes.has(e.target))
  const outs = new Map<string, Edge[]>()
  const targets = new Set<string>()
  for (const e of edges) {
    if (!outs.has(e.source)) outs.set(e.source, [])
    outs.get(e.source)!.push(e)
    targets.add(e.target)
  }
  const next = (id: string) => outs.get(id) ?? []
  const roots = board.nodes.filter((n) => !targets.has(n.id))
  const parents = new Map<string, Edge>()
  const seen = new Set<string>()
  function visit(root: Step) {
    const queue = [root.id]
    seen.add(root.id)
    for (const id of queue)
      for (const e of next(id))
        if (!seen.has(e.target)) {
          parents.set(e.target, e)
          queue.push(e.target)
          seen.add(e.target)
        }
  }
  roots.forEach(visit)
  for (const n of board.nodes)
    if (!seen.has(n.id)) {
      roots.push(n)
      visit(n)
    }
  function path(id: string) {
    const result = [id]
    while (parents.has(id)) {
      id = parents.get(id)!.source
      result.unshift(id)
    }
    return result
  }
  const entry = roots[0]
  const choices = entry ? next(entry.id).filter((e) => !side(e)) : []
  const edge = choices.length === 1 ? choices[0] : undefined
  const decision = edge && next(edge.target).length ? edge.target : entry?.id
  const verb = edge?.label?.trim().replace(/^点(?:击)?/, '').trim()
  const action =
    verb ||
    (edge?.label && title(nodes.get(edge.target)!)) ||
    (entry && title(entry)) ||
    board.title.trim() ||
    '打开模块'
  return { nodes, edges, next, roots, path, entry, decision, action, parents }
}
export function directCount(b: Board) {
  const t = topology(b)
  return t.roots.length === 1 ? t.next(t.entry.id).length || 1 : t.roots.length
}
