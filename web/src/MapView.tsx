import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Boxes,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Container,
  Database,
  Diamond,
  FileText,
  Moon,
  MousePointer2,
  PanelTop,
  ToggleRight,
  Undo2,
  Waypoints,
} from 'lucide-react'
import type { PipelineBoard as Board, PipelineNode as Step } from './pipeline'
import type { Hierarchy } from './hierarchy'
import { Badge } from './ui'
import {
  DRIFT_LABELS,
  dashed,
  directCount,
  drift,
  effectLabel,
  journeySubtitle,
  label,
  planned,
  subtitle,
  title,
  topology,
} from './model'
import { layout } from './layout'
import { formatOverlayBadge, type NodeRunOverlay } from './runs'
import { useHost } from './host'

function icon(n: Step, guard: boolean) {
  if (n.state_effect === 'return') return Undo2
  if (n.state_effect === 'inline') return ToggleRight
  if (n.state_effect === 'silent') return Moon
  if (guard) return Undo2
  if (n.kind === 'error') return CircleAlert
  if (n.kind === 'outcome') return CircleCheck
  if (n.kind === 'branch') return Diamond
  if (n.kind === 'action') return MousePointer2
  if (n.kind === 'page' || /网页|前端|客户端/.test(title(n))) return PanelTop
  if (/数据库|SQL/i.test(n.title)) return Database
  if (/存储|OSS/.test(n.title)) return Archive
  if (/网关|路由/.test(n.title)) return Waypoints
  if (/部署|K8s/.test(n.title)) return Container
  return Boxes
}

export interface MapMemory {
  left?: number
  top?: number
  focus?: string
}
interface Props {
  memory: MapMemory
  graph: Hierarchy
  board: Board
  selected?: string
  list: boolean
  journey: boolean
  open: string[]
  setOpen: (ids: string[]) => void
  details: (n: Step) => void
  enter: (n: Step) => void
  runOverlay?: Map<string, NodeRunOverlay>
}
export function MapView({
  graph,
  memory,
  board,
  selected,
  list,
  journey,
  open,
  setOpen,
  details,
  enter,
  runOverlay,
}: Props) {
  const surface = useRef<HTMLDivElement>(null)
  const initial = useRef(true)
  const detailLabel = useHost().capabilities.readonly ? '查看详情' : '查看详情 / 提要求'
  const [size, resize] = useState([0, 0])
  const tree = board.view_mode === 'tree'
  const t = useMemo(() => topology(board), [board])
  const [focus, setFocus] = useState(memory.focus)
  const active = selected || focus

  useLayoutEffect(() => {
    const view = surface.current!
    const observer = new ResizeObserver(() =>
      resize((old) =>
        old[0] === view.clientWidth && old[1] === view.clientHeight
          ? old
          : [view.clientWidth, view.clientHeight],
      ),
    )
    observer.observe(view)
    return () => observer.disconnect()
  }, [])
  const plot = useMemo(() => layout(board, open, size[0], size[1], journey), [board, open, size, journey])
  const lineage = new Set(
    active
      ? plot.shown
          .path(active)
          .slice(1)
          .map((id) => plot.shown.parents.get(id)!.id)
      : [],
  )
  // Only the canvas scrolls. A drawer resize must not overwrite the pre-open position.
  useLayoutEffect(() => {
    const view = surface.current!
    if (!size[0] || size[0] !== view.clientWidth) return
    const slots = Array.from(view.querySelectorAll<HTMLElement>('.slot'))
    if (initial.current && !selected && memory.focus) {
      slots
        .find((slot) => slot.dataset.id === memory.focus)
        ?.querySelector('button')
        ?.focus({ preventScroll: true })
    }
    initial.current = false
    if (!selected) {
      view.scrollTo(memory.left || 0, memory.top || 0)
      return
    }
    const card = slots.find((c) => c.dataset.id === selected)
    if (!card) return
    const area = view.getBoundingClientRect(),
      box = card.getBoundingClientRect()
    const parent = slots
      .find((c) => c.dataset.id === plot.shown.parents.get(selected)?.source)
      ?.getBoundingClientRect()
    const left = parent && box.right - parent.left <= area.width ? parent.left : box.left
    view.scrollBy(
      Math.max(0, box.right - area.right) || Math.min(0, left - area.left),
      Math.max(0, box.bottom - area.bottom) || Math.min(0, box.top - area.top),
    )
  }, [selected, size, list, memory, plot])
  function toggle(n: Step) {
    const path = plot.shown.path(n.id)
    memory.focus = n.id
    setFocus(n.id)
    setOpen(
      open.includes(n.id)
        ? open.filter((id) => !plot.shown.path(id).includes(n.id))
        : [...new Set([...t.roots.map((r) => r.id), ...path])],
    )
  }
  function card(n: Step, guard = false) {
    const child = graph.children.get(n),
      count = tree ? t.next(n.id).length : 0
    const expanded = open.includes(n.id),
      canExpand = !!(count || child)
    const Icon = icon(n, guard),
      status = graph.signals.get(`${board.board_id}:${n.id}`)
    const plan = planned(graph.snapshot, board, n)
    const stale = drift(graph.snapshot, board, n)
    const driftText = stale && DRIFT_LABELS[stale.state]
    const driftTitle = stale && [driftText, stale.reason].filter(Boolean).join('：')
    const errors = n.error_cases || []
    const badge = errors.length > 1 ? `${errors.length} 条` : errors[0]?.code
    const codeBadge = badge && !title(n).includes(badge) && <Badge tone="error">{badge}</Badge>
    const decision = tree && count && n.kind === 'branch'
    const text = title(n)
    const effect = effectLabel(n)?.replace(/^([↺⟳] )/, '')
    const description =
      journey && tree
        ? journeySubtitle(n) || (decision ? `${count} 种结果` : '')
        : !tree
          ? subtitle(n)
          : decision
            ? `${count} 种结果`
            : ''
    const action = child ? () => enter(n) : count && !list ? () => toggle(n) : () => details(n)
    const kind = guard ? 'guard' : n.kind || 'module'
    const runState = runOverlay?.get(n.id)
    const expandable = !!count && !list
    const actionLabel = child
      ? `进入下一级，${directCount(child)} 个选项`
      : expandable
        ? expanded
          ? '折叠分支'
          : '展开分支'
        : '查看详情'
    const accessible = [text, actionLabel, driftTitle, runState && formatOverlayBadge(runState), status]
      .filter(Boolean)
      .join(' · ')
    return (
      <>
        <button
          className={`card ${kind} ${plan ? 'planned' : ''}`}
          data-effect={n.state_effect}
          data-drift={stale?.state}
          title={[n.title, description, driftTitle].filter(Boolean).join(' · ')}
          onClick={action}
          aria-label={accessible}
          aria-expanded={!child && expandable ? expanded : undefined}
        >
          <span className="type">
            <Icon size={19} />
          </span>
          <span className="card-text">
            <span className="card-heading">
              <strong>{text}</strong>
              {/* Drift comes right after the title and never shrinks; the other badges truncate. */}
              {stale && (
                <Badge tone={stale.state === 'missing' ? 'error' : 'stale'} title={stale.reason} drift>
                  {driftText}
                </Badge>
              )}
              {effect && !text.includes(effect) && <Badge title={effect}>{effect}</Badge>}
              {codeBadge}
              {plan && <Badge>规划中</Badge>}
            </span>
            {runState || status ? (
              <span className="marks">
                {runState && <Badge tone={runState.status}>{formatOverlayBadge(runState)}</Badge>}
                {status && <Badge tone={status === '待确认' ? 'review' : 'neutral'}>{status}</Badge>}
              </span>
            ) : (
              description && description !== text && <small>{description}</small>
            )}
          </span>
          {child && (
            <span className="next">
              <ChevronRight size={17} />
              {directCount(child)}
            </span>
          )}
        </button>
        {expandable && (
          <button
            className="plus"
            aria-label={`${expanded ? '折叠' : '展开'}${text}的 ${count} 个分支`}
            aria-expanded={expanded}
            onClick={() => toggle(n)}
          >
            {expanded ? '−' : `+${count}`}
          </button>
        )}
        {canExpand && (
          <button
            className="step-detail"
            title={detailLabel}
            aria-label={`${text} · ${detailLabel}`}
            onClick={() => details(n)}
          >
            <FileText size={16} />
          </button>
        )}
      </>
    )
  }
  const overflow = !list && size[0] > 0 && (plot.width > size[0] + 1 || plot.height > size[1] + 1)
  const sorted = [...plot.wires].sort(
    (a, b) => Number(lineage.has(a.edge.id)) - Number(lineage.has(b.edge.id)),
  )
  return (
    <div
      ref={surface}
      className="surface"
      data-tree={tree}
      tabIndex={0}
      aria-label="流程画布"
      onScroll={(e) => {
        if (!selected && size[0] === e.currentTarget.clientWidth) {
          memory.left = e.currentTarget.scrollLeft
          memory.top = e.currentTarget.scrollTop
        }
      }}
      onFocusCapture={(e) => {
        const slot = e.target.closest<HTMLElement>('.slot')
        if (slot) {
          memory.focus = slot.dataset.id
        }
      }}
    >
      {overflow && (
        <span className="scroll-hint">{plot.width > size[0] + 1 ? '左右滚动' : '上下滚动'}查看更多</span>
      )}
      {!board.nodes.length ? (
        <p>这里还没有步骤，告诉 AI 你想梳理的流程。</p>
      ) : list ? (
        <div className="text-list">
          {board.nodes.map((n) => (
            <div key={n.id} className="list-row">
              <div className="slot" data-id={n.id} data-active={active === n.id}>
                {card(n)}
              </div>
              <div>
                {t.next(n.id).map((e) => (
                  <button key={e.id} onClick={() => details(t.nodes.get(e.target)!)}>
                    {label(e)} <ChevronRight size={14} />
                    {title(t.nodes.get(e.target)!)}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        size[0] > 0 && (
          <div
            className={plot.dense ? 'plot dense' : 'plot'}
            style={{
              width: plot.width,
              height: plot.height,
              top: `max(0px, calc(50% - ${plot.height / 2}px))`,
            }}
          >
            <svg width={plot.width} height={plot.height} aria-hidden="true">
              <defs>
                {['#758899', '#2056c9'].map((color, i) => (
                  <marker
                    key={color}
                    id={`tip${i}`}
                    markerWidth="10"
                    markerHeight="11"
                    refX="9"
                    refY="5.5"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path d="M0 0L10 5.5L0 11Z" fill={color} />
                  </marker>
                ))}
              </defs>
              {sorted.map(({ edge, d }) => {
                const on = lineage.has(edge.id)
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={on ? '#2056c9' : '#758899'}
                    strokeWidth={on ? 2.5 : 1.6}
                    strokeDasharray={dashed(edge) ? '6 5' : undefined}
                    markerEnd={`url(#tip${+on})`}
                  />
                )
              })}
            </svg>
            {plot.wires.map(({ edge, x, y, width }) => {
              const target = t.nodes.get(edge.target)!
              const text = label(edge)
              if (
                !text ||
                (text === title(target) &&
                  !dashed(edge) &&
                  target.kind !== 'error' &&
                  target.trigger !== text)
              )
                return null
              return (
                <span
                  key={edge.id}
                  className="edge-label"
                  title={text}
                  tabIndex={0}
                  data-active={lineage.has(edge.id)}
                  style={{ left: x, top: y, maxWidth: width }}
                >
                  {text}
                </span>
              )
            })}
            {plot.boxes.map((box) => (
              <div
                className="slot"
                data-root={box.rank === 0}
                data-id={box.id}
                key={box.id}
                data-active={active === box.id}
                style={{ left: box.x, top: box.y - box.h / 2, width: box.w, height: box.h }}
              >
                {card(t.nodes.get(box.id)!, box.guard)}
              </div>
            ))}
          </div>
        )
      )}
    </div>
  )
}
