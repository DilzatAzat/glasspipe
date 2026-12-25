import { useEffect, useRef } from 'react'
import { ArrowUpRight, Box, CircleAlert, CircleCheck, GitFork, MousePointerClick, PanelsTopLeft, TriangleAlert } from 'lucide-react'
import { ModulePorts } from './Architecture'
import { Ticker } from './LiveStream'
import { Agent, agentStyle } from './Status'
import { statuses, type NodeKind, type NodeLiveActivity, type PipelineNode } from './pipeline'
import { latestLive, touched, unresolved, type Rollup } from './hierarchy'

export const kinds = {
  module: { label: '模块', icon: Box },
  page: { label: '页面', icon: PanelsTopLeft },
  action: { label: '交互', icon: MousePointerClick },
  branch: { label: '分支', icon: GitFork },
  outcome: { label: '产出', icon: CircleCheck },
  error: { label: '报错', icon: TriangleAlert },
}

export function KindBadge({ kind = 'module' }: { kind?: NodeKind }) {
  const { label, icon: Icon } = kinds[kind]
  return <span className="kind-badge" data-kind={kind}><Icon size={13} />{label}</span>
}

export function preview(node: PipelineNode) {
  const first = node.error_cases?.[0]
  if (node.kind === 'error' && first) return [first.code, first.message].filter(Boolean).join(' · ')
  if (node.outcome && (node.kind === 'outcome' || !node.trigger)) return `产出：${node.outcome}`
  if (node.trigger) return `触发：${node.trigger}`
  return first?.message ?? ''
}

export interface CardData extends Record<string, unknown> {
  module: PipelineNode
  summary?: Rollup
  open: (id: string) => void
  navigate: (id: string) => void
  tree: boolean
  match?: NodeLiveActivity
  layout: ReturnType<typeof cardLayout>
}

const measure = document.createElement('canvas').getContext('2d')!
measure.font = `600 15px ${getComputedStyle(document.documentElement).fontFamily}`

function hasActivity(summary: Rollup) {
  return summary.active.length > 0 || summary.dirty.size > 0 || summary.recent.size > 0
}

// Match the Flow bounds to the visible rows, including multi-line titles. Only
// compress the footers when a fully populated card approaches the 210px pitch.
export function cardLayout(node: PipelineNode, tree: boolean, summary?: Rollup, match?: NodeLiveActivity) {
  const wrap = measure.measureText(node.title).width > 262
  const body = 72 + (wrap ? 21 : 0) + (tree ? (preview(node) ? 42 : 0) : (node.module_path ? 22 : 0))
  const agent = node.assignee?.trim() ? (node.current_task ? 46 : 28) : 0
  const child = summary ? (hasActivity(summary) ? 60 : 32) : 0
  const compact = body + agent + child > 198
  const base = body + (compact && agent ? 28 : agent) + child
  const tickerRow = !!latestLive(match?.live_events, summary?.latest) && base + 24 <= 198
  return { width: 296, height: Math.min(base, 198) + (tickerRow ? 24 : 0), dense: base > 198, compact, tickerRow }
}

function Bubble({ summary }: { summary: Rollup }) {
  const { dirty, recent, active, blocked } = summary
  const names = [...new Set(active.map(({ node }) => node.assignee?.trim()).filter(Boolean))]
  const local = dirty.size ? `实时改动 · ${dirty.size} 文件` : recent.size ? `近期变更 · ${recent.size} 文件` : ''
  const agent = names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0]
  const label = active.length ? `内部施工${agent ? `：${agent}` : ''}` : `内部${local}`
  return (
    <span className="bubble flex items-center gap-1.5" data-recent={!active.length && !dirty.size}
      title={[names.join('、'), local].filter(Boolean).join(' · ')}>
      <span className="lamp shrink-0" />
      <span className="truncate">{label}</span>
      {active.length > 0 && <span className="ml-auto shrink-0">{active.length} 处活跃</span>}
      {blocked > 0 && <strong className="shrink-0">{blocked} 处卡点</strong>}
      {active.length > 0 && local && <span className="shrink-0">{dirty.size ? `${dirty.size} 文件改动` : '近期变更'}</span>}
    </span>
  )
}

export function NodeCard({ data, selected }: { data: CardData; selected: boolean }) {
  const { module: node, summary, open, navigate, tree, match } = data
  const { id, title, layer, status, kind = 'module', module_path, current_task, detail } = node
  const agent = node.assignee?.trim()
  const errors = node.error_cases?.length ?? 0
  const notes = unresolved(node) + (summary?.notes ?? 0)
  const event = latestLive(match?.live_events, summary?.latest)
  const crowded = !!(notes || event || (match?.dirty_files.length && errors))
  const text = preview(node)
  const { compact, dense, tickerRow } = data.layout
  const timer = useRef<number>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  function drill() {
    clearTimeout(timer.current)
    if (summary) navigate(summary.child.board_id)
  }

  return (
    <>
      <ModulePorts />
      <div className="module-card flex h-full w-full flex-col" data-kind={kind}
        data-status={status} data-live={touched(match) || !!summary?.touched} data-selected={selected} data-compact={compact} data-dense={dense}>
        <button type="button" className="inspect flex min-h-0 w-full flex-1 flex-col text-left" aria-expanded={selected}
          onClick={event => {
            // Don't let opening the inspector move the card between clicks.
            if (!summary || !event.detail) return open(id)
            clearTimeout(timer.current)
            timer.current = window.setTimeout(() => open(id), 280)
          }} onBlur={() => clearTimeout(timer.current)} onDoubleClick={drill}>
          <span className="module-body w-full flex-1">
            <span className="module-meta flex items-center gap-1.5" data-crowded={crowded}>
              <KindBadge kind={kind} />
              {!tree && !crowded && layer && <span className="truncate" title={layer}>{layer}</span>}
              <span className="ml-auto" />
              {notes > 0 && <span className="note-count" title="含下级未解决批注">✎ {notes}</span>}
              {event && !tickerRow ? <Ticker event={event} /> : match?.dirty_files.length ? (
                <span className="passive-dirty"><span className="lamp" />实时改动 · {match.dirty_files.length} 文件</span>
              ) : match?.recent_files.length ? <span className="passive-recent">近期变更</span> : null}
              {errors > 0 && (
                <span className="error-count" title={`${errors} 种报错`}>
                  <TriangleAlert size={12} />{errors}<span className={crowded ? 'sr-only' : ''}>种报错</span>
                </span>
              )}
              {detail.blocker && <span title={detail.blocker} className="text-red-600"><CircleAlert size={14} aria-label="存在卡点" /></span>}
              <span className="lamp shrink-0" style={{ background: statuses[status].color }}
                title={statuses[status].text} aria-label={statuses[status].text} />
            </span>
            <span className="module-title line-clamp-2" title={title}>{title}</span>
            {!tree && module_path && <code className="module-path block truncate" title={module_path}>{module_path}</code>}
            {tree && text && <span className="node-preview line-clamp-2" title={text}>{text}</span>}
          </span>
          {tickerRow && <Ticker event={event} />}
          {agent && (
            <span className="agent-strip block w-full" style={agentStyle(agent)}>
              <Agent name={agent} status={status} />
              {current_task && <span className="block truncate" title={current_task}>{current_task}</span>}
            </span>
          )}
          {summary && hasActivity(summary) && <Bubble summary={summary} />}
        </button>
        {summary && (
          <button className="drill nodrag" onClick={drill} title={`${summary.child.title}：本层 ${summary.child.nodes.length} 个节点，含下级共 ${summary.nodeCount} 个节点`}>
            展开内部 ({summary.nodeCount} 节点) <ArrowUpRight size={15} />
          </button>
        )}
      </div>
    </>
  )
}
