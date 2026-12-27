import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowRight,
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
  Route,
  ToggleRight,
  Undo2,
  Waypoints,
  Zap,
} from 'lucide-react'
import type { PipelineBoard as Board, PipelineNode as Step } from './pipeline'
import type { Hierarchy, Navigate } from './hierarchy'
import { requestHit } from './hierarchy'
import {
  dashed,
  directCount,
  effectLabel,
  journeySubtitle,
  label,
  planned,
  subtitle,
  title,
  topology,
} from './model'
import { layout } from './layout'
import { formatOverlayBadge, SPAN_STATUS_LABELS, type NodeRunOverlay } from './runs'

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

interface Props {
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
  const [size, resize] = useState([0, 0])
  const tree = board.view_mode === 'tree'
  const t = useMemo(() => topology(board), [board])
  const [focus, setFocus] = useState<string>()
  const active = selected || focus

  useLayoutEffect(() => {
    const view = surface.current!
    const observer = new ResizeObserver(() => resize([view.clientWidth, view.clientHeight]))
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
  useLayoutEffect(() => {
    const view = surface.current
    if (!view || !active || list) return
    const card = view.querySelector<HTMLElement>('.slot[data-active=true]')
    if (!card) return
    const bounds = card.getBoundingClientRect(),
      area = view.getBoundingClientRect()
    if (
      bounds.left < area.left ||
      bounds.right > area.right ||
      bounds.top < area.top ||
      bounds.bottom > area.bottom
    )
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, list, size])
  function toggle(n: Step) {
    const path = plot.shown.path(n.id)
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
      signal = graph.signals.get(n)
    const plan = planned(graph.snapshot, board, n)
    const errors = n.error_cases || []
    const badge = errors.length > 1 ? `${errors.length} 条` : errors[0]?.code
    const codeBadge = badge && <small className="code-badge">{badge}</small>
    const decision = tree && count && n.kind === 'branch'
    const text = title(n)
    const effect = effectLabel(n)
    const description =
      journey && tree
        ? journeySubtitle(n) || (decision ? `${count} 种结果` : '')
        : !tree
          ? subtitle(n)
          : decision
            ? `${count} 种结果`
            : n === t.entry && n.title.includes('输入链接')
              ? '输入仓库链接'
              : ''
    const entryTitle =
      !n.short_title && n === t.entry && n.title.includes('输入链接') && board.title.includes('GitHub')
        ? 'GitHub 导入'
        : text
    const action = child ? () => enter(n) : count && !list ? () => toggle(n) : () => details(n)
    const kind = guard ? 'guard' : n.kind || 'module'
    const runState = runOverlay?.get(n.id)
    const runTitle = runState
      ? runState.spans
          .map((sp) => `#${sp.seq} [${SPAN_STATUS_LABELS[sp.status]}] ${sp.title}`)
          .join('\n')
      : undefined
    return (
      <>
        <button
          className={`card ${kind} ${Icon === PanelTop ? 'window' : ''} ${plan ? 'planned' : ''} ${runState ? 'run-touched' : ''}`}
          data-effect={n.state_effect}
          data-run-status={runState?.status}
          title={
            runTitle
              ? `${n.title}\n${runTitle}`
              : journey && description
                ? `${n.title} · ${description}`
                : n.title
          }
          aria-expanded={count && !list ? expanded : undefined}
          onClick={action}
        >
          <span className={`type ${Icon === Boxes ? 'core' : ''}`}>
            <Icon size={tree ? 20 : 21} />
          </span>
          <span className="card-text">
            {effect ? (
              <span className="effect-heading">
                <strong>{entryTitle}</strong>
                <span className="effect-badges">
                  <span className="effect-label">{effect}</span>
                  {codeBadge}
                </span>
              </span>
            ) : (
              <strong>{entryTitle}</strong>
            )}
            {description && description !== text && <small>{description}</small>}
          </span>
          {!effect && codeBadge}
          {child ? (
            <span className="plus">+{directCount(child)}</span>
          ) : (
            !!count &&
            !list && <span className={`plus ${expanded ? 'minus' : ''}`}>{expanded ? '−' : `+${count}`}</span>
          )}
          {(runState || plan) && (
            <span className="card-top-badges">
              {runState && (
                <span className={`run-badge status-${runState.status}`} title={runTitle}>
                  {formatOverlayBadge(runState)}
                </span>
              )}
              {plan && <span className="plan-label">规划中</span>}
            </span>
          )}
          {signal?.size ? (
            <span className="signal">
              <Zap size={12} />
              {signal.has('待确认') ? '待确认' : [...signal][0]}
            </span>
          ) : null}
        </button>
        {canExpand && (
          <button
            className="step-detail"
            title="查看详情 / 提要求"
            aria-label={`${text} · 查看详情 / 提要求`}
            onClick={() => details(n)}
          >
            <FileText size={14} />
            详情 / 提要求
          </button>
        )}
        {child && !!count && !list && (
          <button className="siblings" onClick={() => toggle(n)}>
            {expanded ? '−' : `+${count}`} 本层
          </button>
        )}
      </>
    )
  }
  const sorted = [...plot.wires].sort(
    (a, b) => Number(lineage.has(a.edge.id)) - Number(lineage.has(b.edge.id)),
  )
  return (
    <div ref={surface} className="surface">
      {!board.nodes.length ? (
        <p>这里还没有步骤，告诉 AI 你想梳理的流程。</p>
      ) : list ? (
        <div className="text-list">
          {board.nodes.map((n) => (
            <div key={n.id} className="list-row">
              <div className="slot" data-active={active === n.id}>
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
            style={{ width: plot.width, height: plot.height }}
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
            {plot.wires.map(({ edge, x, y, width }) => (
              <span
                key={edge.id}
                className="edge-label"
                title={edge.label || '条件未记录'}
                data-active={lineage.has(edge.id)}
                style={{ left: x, top: y, width }}
              >
                {label(edge)}
              </span>
            ))}
            {plot.boxes.map((box) => (
              <div
                className="slot"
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

export function Guide({ graph, board, go }: { graph: Hierarchy; board: Board; go: Navigate }) {
  const report = graph.snapshot.requests.find(
    (r) => r.state === 'review' && graph.snapshot.boards[r.board_id]?.nodes.some((n) => n.id === r.node_id),
  )
  const edit = graph.edits[0]
  if (report || edit) {
    const b = report ? graph.snapshot.boards[report.board_id] : edit.board
    const n = report ? b.nodes.find((n) => n.id === report.node_id)! : edit.node
    const shared = edit && graph.shared.get(edit.event.id)
    return (
      <div className="guide purple">
        <Zap />
        <div>
          <h2>
            {report
              ? `${report.claimed_by || 'AI'} 报告修改完成 · ${title(n)}`
              : `${edit.event.agent} 近期编辑了关联文件`}
          </h2>
          <p>
            {report
              ? report.result_summary
              : shared && shared > 1
                ? `同文件关联 ${shared} 处，暂不能确定具体改动范围`
                : title(n)}
          </p>
        </div>
        <button
          className="primary"
          onClick={() => go(b.board_id, n.id, report ? requestHit(report, n) : undefined)}
        >
          顺着框架看影响 <ArrowRight />
        </button>
      </div>
    )
  }
  if (graph.isJourney(board)) return null
  const tour = graph.tour(board)
  if (!tour) return null
  return (
    <div className="guide">
      <Route size={30} />
      <div>
        <h2>试走一条真实路线</h2>
        <p>{tour.steps.join('　→　')}</p>
      </div>
      <button className="primary" onClick={() => go(tour.board.board_id)}>
        看 {tour.count} 种结果 <ArrowRight />
      </button>
    </div>
  )
}
