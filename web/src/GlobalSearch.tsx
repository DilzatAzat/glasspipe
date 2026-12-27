import { title } from './model'
import { useEffect, useMemo, useRef, useState } from 'react'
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

function buildIndex(graph: Hierarchy) {
  const rows: { hit: SearchHit; text: string }[] = []
  function add(hit: SearchHit, ...terms: (string | null | undefined)[]) {
    rows.push({ hit, text: terms.join(' ').toLowerCase() })
  }
  const { boards, cold_start, node_freshness } = graph.snapshot
  for (const board of Object.values(boards))
    for (const n of board.nodes) {
      const base = { board_id: board.board_id, node_id: n.id, node_title: n.title }
      const resolved = node_freshness[`${board.board_id}:${n.id}`]?.resolved_anchors
      function source(id?: string) {
        if (!id) return
        const a = resolved?.find((a) => a.anchor_id === id)
        return a ? { ...a, line: a.focus_line } : n.anchors?.find((a) => a.id === id)
      }
      for (const e of n.error_cases ?? []) {
        const a = source(e.anchor_id) ?? resolved?.find((a) => a.text === e.message) ?? resolved?.[0]
        add(
          {
            ...base,
            kind: 'error_case',
            matched_field: 'error_case',
            snippet: e.message,
            anchor: a && { path: a.path, text: e.message },
          },
          e.condition,
          e.message,
          e.code,
        )
      }
      for (const [field, value] of Object.entries({
        title: n.title,
        alias: title(n),
        trigger: n.trigger,
        outcome: n.outcome,
      }))
        if (value) add({ ...base, kind: 'node', matched_field: field, snippet: value }, value)
      for (const a of n.anchors ?? [])
        add(
          { ...base, kind: 'node', matched_field: 'anchor', snippet: n.title, anchor: source(a.id) ?? a },
          a.path,
          a.text,
          a.symbol,
        )
      n.trace?.forEach((step, i) =>
        add(
          {
            ...base,
            kind: 'node',
            matched_field: 'trace',
            trace_index: i,
            snippet: `${step.stage} · ${step.title}`,
            anchor: source(step.anchor_id),
          },
          step.stage,
          step.title,
          step.detail,
        ),
      )
    }
  for (const e of cold_start?.entries ?? [])
    add(
      { kind: 'discovered_entry', matched_field: 'cold_start', snippet: e.label, anchor: e.anchor },
      e.label,
      e.anchor.path,
      e.anchor.symbol,
    )
  for (const e of cold_start?.error_literals ?? [])
    add(
      {
        kind: 'discovered_literal',
        matched_field: 'cold_start',
        snippet: e.message,
        anchor: { ...e.occurrences[0], text: e.message },
      },
      e.message,
      e.code,
    )
  return rows
}
function resultId(h: SearchHit) {
  return JSON.stringify([
    h.kind,
    h.board_id,
    h.node_id,
    h.trace_index,
    h.kind === 'node' ? null : h.anchor?.text || h.snippet,
    h.node_id ? null : h.anchor?.path,
  ])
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
  const steps = new Set(
    results.filter((h) => h.trace_index != null).map((h) => JSON.stringify([h.board_id, h.node_id])),
  )
  for (const row of results) {
    const h = withLine(graph, row),
      a = h.anchor,
      b = graph.snapshot.boards[h.board_id || ''],
      n = b?.nodes.find((n) => n.id === h.node_id)
    const key = JSON.stringify([h.board_id, h.node_id]),
      literal = JSON.stringify([a?.path, a?.text || h.snippet])
    const identity = resultId(h)
    if (h.matched_field === 'trace' && h.trace_index == null && steps.has(key)) continue
    if (
      seen.has(identity) ||
      (h.kind === 'node' && h.trace_index == null && literals.has(key + literal)) ||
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
  const groups = new Map<string, SearchHit[]>()
  for (const h of hits) {
    const group = h.node_id ? JSON.stringify([h.board_id, h.node_id]) : resultId(h)
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(h)
  }
  return [...groups.values()].flat().slice(0, 40)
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
  const [selected, setSelected] = useState<string>()
  const dialog = useRef<HTMLDialogElement>(null)
  const q = value.trim()
  const { boards, cold_start, node_freshness } = graph.snapshot
  const index = useMemo(() => buildIndex(graph), [boards, cold_start, node_freshness])
  const hits = useMemo(() => {
    if (!q) return []
    const query = q.toLowerCase()
    const local = index.filter((row) => row.text.includes(query)).map((row) => row.hit)
    return cleanHits(
      graph,
      [...local, ...results].sort((a, b) => priority(a) - priority(b)),
    )
  }, [index, q, results])
  const cursor = Math.max(
    0,
    hits.findIndex((h) => resultId(h) === selected),
  )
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
          setResults(hits)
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
          role="combobox"
          aria-expanded="true"
          aria-controls="search-hits"
          aria-activedescendant={hits.length ? `hit-${cursor}` : undefined}
          autoFocus
          placeholder="搜功能、粘贴报错原文或输入文件名"
          value={value}
          onChange={(e) => {
            const value = e.target.value
            setValue(value)
            setSelected(undefined)
            if (value.trim() !== q) setResults([])
          }}
          onKeyDown={(e) => {
            if (!hits.length) return
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              choose(hits[cursor] || hits[0])
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setSelected(
                resultId(hits[(cursor + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length]),
              )
            }
          }}
        />
        <button className="icon-button" aria-label="关闭搜索" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div id="search-hits" className="search-results" role="listbox">
        {!hits.length && (
          <p className="empty">
            {q ? '暂无匹配项，试试关键词或错误码。' : `在 ${graph.snapshot.project_name} 的地图和代码中查找`}
          </p>
        )}
        {hits.map((h, i) => (
          <button
            key={resultId(h)}
            id={`hit-${i}`}
            role="option"
            aria-selected={i === cursor}
            onClick={() => choose(h)}
          >
            <strong>
              {h.trace_index != null && `第 ${h.trace_index + 1} 步 · `}
              {h.snippet}
            </strong>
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
