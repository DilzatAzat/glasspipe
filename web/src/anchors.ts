import type {
  ErrorCase,
  FileReadResponse,
  NodeFreshness,
  PipelineNode,
  ResolvedAnchor,
  SearchHit,
} from './pipeline'

export type Target = Pick<ResolvedAnchor, 'path'> & Partial<ResolvedAnchor> & { unverified?: boolean }
export interface Evidence {
  key: string
  notFound: boolean
  line?: number
}
export const previewKey = (a: Target, explicitLine?: number) =>
  JSON.stringify([a.path, a.symbol, a.text, a.focus_line, explicitLine])
export const unavailable = (a: Target) => a.exists === false || (!a.unverified && a.kind === 'missing')
export const invalid = (a: Target) => unavailable(a) || (!a.unverified && !!a.issue)
export const location = (path: string, line?: number) => (line ? `${path}:${line}` : path)

export function targets(node: PipelineNode, freshness?: NodeFreshness): Target[] {
  const resolved = freshness?.resolved_anchors
  if (resolved?.length) {
    const verified =
      freshness?.state === 'unverified'
        ? resolved.map((a) => ({ ...a, unverified: a.exists !== false }))
        : resolved
    const missing = (node.anchors ?? []).filter(
      (a) =>
        !resolved.some(
          (r) =>
            r.path === a.path && (a.id ? r.anchor_id === a.id : r.text === a.text && r.symbol === a.symbol),
        ),
    )
    return [...verified, ...missing.map((a) => ({ ...a, anchor_id: a.id, unverified: true }))]
  }
  return (node.anchors ?? []).map((a) => ({
    ...a,
    anchor_id: a.id,
    issue: freshness?.state === 'missing' ? freshness.reason || '找不到原文件' : undefined,
  }))
}

export function errorIndex(node: PipelineNode, hit?: SearchHit) {
  if (hit?.kind !== 'error_case') return -1
  const errors = node.error_cases ?? []
  const exact = errors.filter((e) => e.message === hit.anchor?.text)
  const matches = exact.length
    ? exact
    : errors.filter(
        (e) =>
          hit.snippet.includes(e.message) ||
          e.message === hit.snippet ||
          e.condition === hit.snippet ||
          e.code === hit.snippet,
      )
  // Duplicate wording can describe different conditions; let the user disambiguate.
  return matches.length === 1 ? errors.indexOf(matches[0]) : -1
}

export function targetFor(
  anchors: Target[],
  error?: ErrorCase,
  source?: SearchHit['anchor'],
): Target | undefined {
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
  const a =
    linked || literal || hit || anchors.find((a) => !invalid(a) && a.kind !== 'directory') || anchors[0]
  if (!a) return
  const line = source?.path === a.path ? source.line : undefined
  if (error) {
    // The anchor chooses the file, never the line. Even a linked anchor can
    // describe a symbol or a different literal from the selected error.
    const exact = anchors.find((t) => t.path === a.path && t.text === error.message && !t.symbol)
    return (
      exact ?? { ...a, symbol: undefined, match_lines: undefined, text: error.message, focus_line: undefined }
    )
  }
  return hit
    ? {
        ...a,
        symbol: source?.symbol ?? a.symbol,
        text: source?.text ?? a.text,
        focus_line: line ?? a.focus_line,
      }
    : a
}

export function occurrences(a: Target, file?: FileReadResponse) {
  // Once the file has been read, only this request's matches are evidence.
  const matches = file
    ? (file.matches ?? [])
        .filter((m) => !(a.text && !a.symbol && m.match_kind === 'symbol'))
        .map((m) => m.line)
    : (a.match_lines ?? [])
  const lines = [...new Set(matches)].sort((x, y) => x - y)
  const shared = a.shared_nodes?.length ?? 0
  const warning = [
    lines.length > 1 && `文件内命中 ${lines.length} 处`,
    shared >= 1 && `另有 ${shared} 个节点共用此位置`,
  ]
    .filter(Boolean)
    .join(' · ')
  return { lines, warning }
}
