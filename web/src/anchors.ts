import type {
  ErrorCase,
  FileReadResponse,
  NodeFreshness,
  PipelineNode,
  ResolvedAnchor,
  SearchHit,
} from './pipeline'

export type Target = Pick<ResolvedAnchor, 'path'> & Partial<ResolvedAnchor>
export interface Evidence {
  path: string
  line?: number
  warning: string
}
export const targetKey = (a: Target) => a.anchor_id || JSON.stringify([a.path, a.symbol, a.text])
export const invalid = (a: Target) => a.kind === 'missing' || a.exists === false || !!a.issue
export const location = (path: string, line?: number) => (line ? `${path}:${line}` : path)

export function targets(node: PipelineNode, freshness?: NodeFreshness): Target[] {
  const resolved = freshness?.resolved_anchors
  if (resolved?.length) return resolved
  return (node.anchors ?? []).map((a) => ({
    ...a,
    anchor_id: a.id,
    issue: freshness?.state === 'missing' ? freshness.reason || '定位失效' : undefined,
  }))
}

export function errorIndex(node: PipelineNode, hit?: SearchHit) {
  if (hit?.kind !== 'error_case') return -1
  const errors = node.error_cases ?? []
  const index = errors.findIndex((e) => e.message === hit.anchor?.text || hit.snippet.includes(e.message))
  if (index !== -1) return index
  return errors.findIndex(
    (e) => e.message.includes(hit.snippet) || e.condition === hit.snippet || e.code === hit.snippet,
  )
}

export function targetFor(anchors: Target[], error?: ErrorCase, source?: SearchHit['anchor']): Target | undefined {
  const linked = error?.anchor_id && anchors.find((a) => a.anchor_id === error.anchor_id)
  const literal = error && anchors.find((a) => a.text === error.message)
  const hit =
    source &&
    (anchors.find(
      (a) =>
        a.path === source.path &&
        (!source.text || a.text === source.text) &&
        (!source.symbol || a.symbol === source.symbol),
    ) ??
      anchors.find((a) => a.path === source.path))
  const a = linked || literal || hit || anchors.find((a) => !invalid(a) && a.kind !== 'directory') || anchors[0]
  if (!a) return
  const line = source?.path === a.path ? source.line : undefined
  if (error) {
    // A previous focus on another literal must not override the selected message.
    if (linked || literal) return { ...a, text: a.text || error.message, focus_line: line ?? a.focus_line }
    return { ...a, symbol: undefined, match_lines: undefined, text: error.message, focus_line: line }
  }
  return hit
    ? { ...a, symbol: source?.symbol ?? a.symbol, text: source?.text ?? a.text, focus_line: line ?? a.focus_line }
    : a
}

export function occurrences(a: Target, file?: FileReadResponse) {
  const lines = [...new Set([...(a.match_lines ?? []), ...(file?.matches ?? []).map((m) => m.line)])].sort(
    (x, y) => x - y,
  )
  const shared = a.shared_nodes?.length ?? 0
  const warning = [lines.length > 1 && `文件内命中 ${lines.length} 处`, shared && `关联 ${shared} 个地图节点`]
    .filter(Boolean)
    .join(' · ')
  return { lines, warning }
}
