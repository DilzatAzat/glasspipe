import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, Layers, PencilLine, TriangleAlert, Workflow } from 'lucide-react'
import { latestLive, touched, unresolved, type Hierarchy, type Rollup } from './hierarchy'
import { Ticker } from './LiveStream'
import { kinds, preview } from './NodeCard'
import { NodeInspector, type InspectorProps } from './NodeInspector'
import type { PipelineBoard, PipelineNode } from './pipeline'

interface ExplorerProps {
  graph: Hierarchy
  path: PipelineBoard[]
  inspector?: InspectorProps
  navigate: InspectorProps['navigate']
}

function groups(board: PipelineBoard) {
  const layers = new Map<string, PipelineNode[]>()
  for (const node of board.nodes) {
    const key = node.layer?.trim() || ''
    if (!layers.has(key)) layers.set(key, [])
    layers.get(key)!.push(node)
  }
  return [...layers]
}

function Entry({ node, graph, summary, selected, select }: {
  node: PipelineNode; graph: Hierarchy; summary?: Rollup; selected: boolean; select: () => void
}) {
  const kind = node.kind ?? 'module'
  const { icon: Icon, label } = kinds[kind]
  const text = preview(node)
  const notes = unresolved(node) + (summary?.notes ?? 0)
  const match = graph.matches.get(node)
  const event = latestLive(match?.live_events, summary?.latest)
  const dirty = match?.dirty_files.length || summary?.dirty.size
  const signal = graph.signal(node)
  return (
    <button className="explorer-entry" data-kind={kind} aria-pressed={selected} onClick={select}>
      <span className="entry-heading">
        <span className="entry-icon" title={label}><Icon size={16} aria-label={label} /></span>
        <strong>{node.title}</strong>
        {summary && <span className="branch-count"><ChevronRight size={14} />{summary.child.nodes.length}</span>}
      </span>
      {text && <span className="entry-summary truncate" title={text}>{text}</span>}
      <span className="entry-flags">
        {!!node.error_cases?.length && <span className="error-count"><TriangleAlert size={12} />{node.error_cases.length} 种报错</span>}
        {notes > 0 && <span className="note-count" title="含下级未解决批注"><PencilLine size={12} />{notes}</span>}
        {signal && signal.type !== 'dirty' && <span className="entry-status" data-signal={signal.type}>{signal.label}</span>}
      </span>
      {(touched(match) || !!summary?.touched) && (
        <Ticker event={event} text={dirty ? `实时改动 · ${dirty} 文件` : undefined} />
      )}
    </button>
  )
}

// Native horizontal scrolling remains available. Also expose one-column steps
// for mouse users on systems where scrollbars are normally invisible.
function ColumnControls({ rail, count }: { rail: RefObject<HTMLDivElement | null>; count: number }) {
  const [range, setRange] = useState({ first: 1, last: count })
  useEffect(() => {
    const strip = rail.current
    if (!strip) return
    const update = () => {
      const width = strip.scrollWidth / count
      const offset = Math.round(strip.scrollLeft / width)
      const last = Math.min(count, offset + Math.round(strip.clientWidth / width))
      setRange(previous => previous.first === offset + 1 && previous.last === last ? previous : { first: offset + 1, last })
    }
    const observer = new ResizeObserver(update)
    observer.observe(strip)
    strip.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', update)
    }
  }, [rail, count])
  if (range.first === 1 && range.last === count) return null
  function step(direction: number) {
    const strip = rail.current
    if (strip) strip.scrollBy({ left: direction * strip.scrollWidth / count })
  }
  return (
    <div className="column-controls">
      <button className="icon-button" title="向左查看上一栏" disabled={range.first === 1} onClick={() => step(-1)}><ChevronLeft size={16} /></button>
      <span>第 {range.first === range.last ? range.first : `${range.first}–${range.last}`} 栏 / 共 {count} 栏</span>
      <button className="icon-button" title="向右查看下一栏" disabled={range.last === count} onClick={() => step(1)}><ChevronRight size={16} /></button>
    </div>
  )
}

export function ExplorerView({ graph, path, inspector, navigate }: ExplorerProps) {
  const rail = useRef<HTMLDivElement>(null)
  const extra = inspector?.summary?.child
  const columns = useMemo(() => {
    const boards = extra ? [...path, extra] : path
    return boards.map((board, i) => ({
      board, groups: groups(board), summaries: graph.rollups(boards.slice(0, i + 1)),
      owner: board.nodes.find(node => boards[i + 1] && graph.children.get(node) === boards[i + 1]),
    }))
  }, [graph, path, extra])
  const boardId = path.at(-1)?.board_id
  const selected = inspector?.node.id
  useEffect(() => {
    const strip = rail.current
    if (!strip) return
    for (const entry of strip.querySelectorAll<HTMLElement>('[aria-pressed="true"]')) {
      const list = entry.closest<HTMLElement>('.column-list')!
      const bounds = entry.getBoundingClientRect()
      const viewport = list.getBoundingClientRect()
      if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) list.scrollTop += bounds.top - viewport.top - 8
    }
    const reveal = () => strip.scrollTo({ left: strip.scrollWidth })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [boardId, selected, extra?.board_id])

  return (
    <div className="explorer flex h-full">
      <div className="column-area">
        <div className="column-rail" ref={rail} aria-label="结构穿透" tabIndex={0}>
          {columns.map(({ board, groups, summaries, owner }) => {
            const Icon = board.view_mode === 'tree' ? Workflow : Layers
            return (
              <section className="explorer-column" key={board.board_id} aria-label={board.title}>
                <h2><Icon size={16} />{board.title}<span>{board.nodes.length}</span></h2>
                <div className="column-list">
                  {!groups.length && <p>此画布暂无节点</p>}
                  {groups.map(([layer, nodes]) => (
                    <div key={layer}>
                      {layer && <h3>{layer}</h3>}
                      {nodes.map(node => (
                        <Entry key={node.id} node={node} graph={graph} summary={summaries.get(node.id)}
                          selected={board.board_id === boardId ? node.id === selected : owner === node}
                          select={() => navigate(board.board_id, node.id)} />
                      ))}
                    </div>
                  ))}
                  {graph.unowned.get(board)?.map(child => (
                    <button key={child.board_id} className="explorer-entry" onClick={() => navigate(child.board_id)}>
                      {child.title} › {child.nodes.length}
                    </button>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
        <ColumnControls rail={rail} count={columns.length} />
      </div>
      <aside className="workbench" aria-label="节点工作台">
        {inspector ? <NodeInspector key={JSON.stringify([boardId, selected])} {...inspector} /> : <p>选择节点查看详情</p>}
      </aside>
    </div>
  )
}
