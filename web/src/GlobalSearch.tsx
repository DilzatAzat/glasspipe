import { title } from './model'
import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { BoardActions } from './useBoards'
import type { Hierarchy } from './hierarchy'
import type { SearchHit } from './pipeline'

const priority = (h: SearchHit) =>
  h.kind === 'error_case'
    ? 0
    : h.kind === 'node'
      ? h.matched_field === 'title'
        ? 1
        : h.matched_field === 'anchor'
          ? 2
          : 3
      : 4

function localHits(graph: Hierarchy, q: string): SearchHit[] {
  const found: SearchHit[] = []
  const includes = (s?: string | null) => s?.toLowerCase().includes(q.toLowerCase())
  const { boards, cold_start, node_freshness } = graph.snapshot
  for (const board of Object.values(boards))
    for (const n of board.nodes) {
      const base = {
        board_id: board.board_id,
        node_id: n.id,
        node_title: n.title,
        breadcrumb: graph.trail(board).map((b) => b.title),
      }
      const anchors = node_freshness[`${board.board_id}:${n.id}`]?.resolved_anchors
      for (const e of n.error_cases ?? [])
        if ([e.condition, e.message, e.code].some(includes)) {
          const a =
            anchors?.find((a) => a.text === e.message || (e.anchor_id && a.anchor_id === e.anchor_id)) ??
            anchors?.[0]
          found.push({
            ...base,
            kind: 'error_case',
            matched_field: 'error_case',
            snippet: e.message,
            anchor: a && { path: a.path, symbol: a.symbol, text: e.message },
          })
        }
      const step = n.trace?.find((step) => includes(step.title) || includes(step.detail))
      const fields = {
        title: n.title,
        alias: title(n),
        anchor: n.anchors?.flatMap((a) => [a.path, a.symbol, a.text]).join(' '),
        trigger: n.trigger,
        outcome: n.outcome,
        trace: step && `${step.stage} · ${includes(step.title) ? step.title : step.detail}`,
      }
      const hit = Object.entries(fields).find(([, v]) => includes(v))
      if (hit) {
        const trace = hit[0] === 'trace'
        const a = trace
          ? anchors?.find((a) => step?.anchor_id && a.anchor_id === step.anchor_id)
          : anchors?.find((a) => [a.path, a.symbol, a.text].some(includes)) ?? anchors?.[0]
        const fallback = trace
          ? n.anchors?.find((a) => step?.anchor_id && a.id === step.anchor_id)
          : n.anchors?.[0]
        found.push({
          ...base,
          kind: 'node',
          matched_field: hit[0],
          snippet: hit[1]!,
          anchor: a ? { ...a, line: a.focus_line } : fallback,
        })
      }
    }
  for (const e of cold_start?.entries ?? [])
    if ([e.label, e.anchor.path, e.anchor.symbol].some(includes)) {
      found.push({
        kind: 'discovered_entry',
        matched_field: 'cold_start',
        snippet: e.label,
        anchor: e.anchor,
      })
    }
  for (const e of cold_start?.error_literals ?? [])
    if ([e.message, e.code].some(includes)) {
      found.push({
        kind: 'discovered_literal',
        matched_field: 'cold_start',
        snippet: e.message,
        anchor: { ...e.occurrences[0], text: e.message },
      })
    }
  return found.sort((a, b) => priority(a) - priority(b)).slice(0, 30)
}

function withLine(graph: Hierarchy, hit: SearchHit): SearchHit {
  const { anchor, board_id, node_id } = hit
  if (!anchor || anchor.line || !board_id || !node_id) return hit
  const resolved = graph.snapshot.node_freshness[`${board_id}:${node_id}`]?.resolved_anchors
  const same = resolved?.filter(
    (a) =>
      a.path === anchor.path &&
      (!anchor.symbol || anchor.symbol === a.symbol) &&
      (!anchor.text || anchor.text === a.text),
  )
  const line = same?.length === 1 ? same[0].focus_line : undefined
  return line ? { ...hit, anchor: { ...anchor, line } } : hit
}

function cleanHits(graph: Hierarchy, results: SearchHit[]) {
  const seen = new Set<string>(),
    literals = new Set<string>()
  const hits: SearchHit[] = []
  for (const row of results) {
    const h = withLine(graph, row),
      a = h.anchor,
      b = graph.snapshot.boards[h.board_id || ''],
      n = b?.nodes.find((n) => n.id === h.node_id)
    const key = JSON.stringify([h.board_id, h.node_id]),
      literal = JSON.stringify([a?.path, a?.text || h.snippet])
    const identity = h.kind === 'error_case' ? key + literal : n ? key : literal
    if (
      seen.has(identity) ||
      (h.kind === 'node' && literals.has(key + literal)) ||
      (h.kind === 'discovered_literal' && literals.has(literal))
    )
      continue
    seen.add(identity)
    if (h.kind === 'error_case') {
      literals.add(literal)
      literals.add(key + literal)
    }
    const trail = b ? graph.trail(b) : []
    const path = trail.slice(1).map((child, i) => {
      const owner = graph.ownerOf(trail[i], child)
      return owner ? title(owner) : child.title
    })
    if (n && path.at(-1) !== title(n)) path.push(title(n))
    hits.push({
      ...h,
      snippet:
        h.kind === 'error_case'
          ? a?.text || h.snippet
          : h.matched_field === 'trace'
            ? h.snippet
            : (n?.title ?? h.snippet),
      breadcrumb: path,
    })
  }
  return hits
}

export function GlobalSearch({
  graph,
  projectRequest,
  close,
  choose,
}: {
  graph: Hierarchy
  projectRequest: BoardActions['projectRequest']
  close: () => void
  choose: (hit: SearchHit) => void
}) {
  const [value, setValue] = useState('')
  const [results, setResults] = useState<SearchHit[]>([])
  const [cursor, setCursor] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const q = value.trim()
  // The server knows source titles, but older snapshots don't index display aliases.
  const aliases = q ? localHits(graph, q).filter((h) => h.matched_field === 'alias') : []
  const hits = cleanHits(graph, [...results, ...aliases])
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    if (!q) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const { hits } = await projectRequest<{ hits: SearchHit[] }>(
          `/api/search?q=${encodeURIComponent(q)}`,
          {
            signal: controller.signal,
          },
        )
        if (!controller.signal.aborted) {
          setResults(hits.sort((a, b) => priority(a) - priority(b)))
          setCursor(0)
        }
      } catch {
        /* The local index remains available offline. */
      }
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, projectRequest])
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])
  return (
    <dialog
      ref={dialog}
      className="search-dialog"
      aria-label="全局搜索"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="search-input row">
        <Search size={18} />
        <input
          autoFocus
          placeholder="搜功能、粘贴报错原文或输入文件名"
          value={value}
          onChange={(e) => {
            const value = e.target.value
            setValue(value)
            setCursor(0)
            if (value.trim() !== q) setResults(value.trim() ? localHits(graph, value.trim()) : [])
          }}
          onKeyDown={(e) => {
            if (!hits.length) return
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) choose(hits[cursor] || hits[0])
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setCursor((cursor + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length)
            }
          }}
        />
        <button className="icon-button" aria-label="关闭搜索" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="search-results" role="listbox">
        {!hits.length && (
          <p className="empty">
            {q ? '暂无匹配项，试试关键词或错误码。' : `在 ${graph.snapshot.project_name} 的地图和代码中查找`}
          </p>
        )}
        {hits.map((h, i) => (
          <button key={i} role="option" aria-selected={i === cursor} onClick={() => choose(h)}>
            <strong>{h.snippet}</strong>
            <span className="meta">
              {h.breadcrumb?.join(' › ') || '代码线索'}
              {h.anchor && (
                <code title={h.anchor.path}>
                  {h.anchor.path.split('/').pop()}
                  {h.anchor.line && `:${h.anchor.line}`}
                </code>
              )}
            </span>
          </button>
        ))}
      </div>
    </dialog>
  )
}
