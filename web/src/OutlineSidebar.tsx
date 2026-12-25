import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronRight, Layers, ListTree, Network, Workflow } from 'lucide-react'
import { kinds } from './NodeCard'
import type { Hierarchy } from './hierarchy'
import type { PipelineBoard, PipelineNode } from './pipeline'

interface OutlineProps {
  graph: Hierarchy
  path: PipelineBoard[]
  selected?: string
  navigate: (board: string, node?: string) => void
  visible: boolean
}

interface Row {
  board: PipelineBoard
  node?: PipelineNode
  depth: number
  end?: boolean
}

function Signal({ value }: { value: ReturnType<Hierarchy['signal']> }) {
  if (!value) return null
  return <span className="lamp signal shrink-0" data-signal={value.type} title={value.label} aria-label={value.label} />
}

export function OutlineSidebar({ graph, path, selected, navigate, visible }: OutlineProps) {
  const [expanded, setExpanded] = useState(new Map<string, boolean>())
  const current = path.at(-1)
  const pathKey = JSON.stringify(path.map(board => board.board_id))
  const list = useRef<HTMLElement>(null)
  // Preserve manual folds through snapshots and watcher ticks, revealing the
  // current branch only when navigating to a different location.
  useEffect(() => {
    const ids: string[] = JSON.parse(pathKey)
    setExpanded(previous => {
      const next = new Map(previous)
      ids.forEach(id => next.set(id, true))
      return next
    })
  }, [pathKey, selected])
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [pathKey, selected, visible])
  if (!visible) return null

  const rows = []
  const stack: Row[] = graph.roots.map(board => ({ board, depth: 0 })).reverse()
  const ancestors = new Set<PipelineBoard>()
  // Walk visible branches only. Exit markers let shared boards appear under
  // separate owners without following a back-link or recursing on the JS stack.
  while (stack.length) {
    const { board, node, depth, end } = stack.pop()!
    if (end) {
      ancestors.delete(board)
      continue
    }
    const child = node && graph.children.get(node)
    const branch = node ? child : board
    const expandable = branch && !ancestors.has(branch)
    const open = expandable && (expanded.get(branch.board_id) ?? depth === 0)
    if (open) {
      ancestors.add(branch)
      stack.push({ board: branch, depth, end: true })
      for (const extra of [...(graph.unowned.get(branch) ?? [])].reverse()) {
        if (!ancestors.has(extra)) stack.push({ board: extra, depth: depth + 1 })
      }
      for (const item of [...branch.nodes].reverse()) stack.push({ board: branch, node: item, depth: depth + 1 })
    }
    const title = node?.title ?? board.title
    const kind = node?.kind ?? 'module'
    const Icon = node ? kinds[kind].icon : Layers
    const BoardIcon = child?.view_mode === 'tree' ? Workflow : Network
    const active = current === board && selected === node?.id
    rows.push(
      <div key={rows.length} className="outline-row flex items-center" data-root={!node} data-active={active}
        style={{ paddingLeft: Math.min(6, depth) * 14 }}>
        {expandable ? (
          <button className="fold" aria-label={`${open ? '折叠' : '展开'}${title}`} aria-expanded={open}
            onClick={() => setExpanded(new Map(expanded).set(branch.board_id, !open))}>
            <ChevronRight size={14} />
          </button>
        ) : <span className="fold" />}
        <button className="outline-link flex min-w-0 flex-1 items-center gap-2" data-kind={kind}
          aria-current={active ? 'location' : undefined} onClick={() => navigate(board.board_id, node?.id)} title={title}>
          <Icon size={15} className="shrink-0" />
          <span className="truncate">{title}</span>
          <Signal value={graph.signal(node ?? board)} />
          {!node && <span className="ml-auto tabular-nums text-xs text-slate-500">{board.nodes.length}</span>}
        </button>
        {expandable && child && (
          <button className="outline-jump flex items-center" title={`进入${child.title}（${child.nodes.length} 个节点）`}
            aria-label={`进入${child.title}`} onClick={() => navigate(child.board_id)}>
            {child.nodes.length}<ArrowUpRight size={13} />
          </button>
        )}
      </div>,
    )
    if (open && child) {
      rows.push(
        <button key={rows.length} className="outline-board flex items-center gap-2" title={child.title}
          style={{ paddingLeft: Math.min(6, depth + 1) * 14 + 24 }} onClick={() => navigate(child.board_id)}
          aria-current={current === child && !selected ? 'location' : undefined}>
          <BoardIcon size={14} className="shrink-0" /><span className="truncate">{child.title}</span>
          <Signal value={graph.signal(child)} />
        </button>,
      )
    }
  }
  return (
    <nav ref={list} className="outline-panel shrink-0 overflow-y-auto bg-white" aria-label="项目大纲" id="outline">
      <h2 className="flex items-center gap-2"><ListTree size={16} />项目大纲</h2>
      {rows}
    </nav>
  )
}
