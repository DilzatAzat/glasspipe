import { useEffect, useRef } from 'react'
import { ArrowUpRight, Box, CircleCheck, GitFork, MousePointerClick, PanelsTopLeft, TriangleAlert } from 'lucide-react'
import { ModulePorts } from './Architecture'
import { Agent, agentStyle } from './Status'
import { statuses, type NodeKind, type PipelineNode } from './pipeline'
import type { Rollup } from './hierarchy'

const kinds = {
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

function preview(node: PipelineNode) {
  const first = node.error_cases?.[0]
  if (node.kind === 'error' && first) return [first.code, first.message].filter(Boolean).join(' · ')
  if (node.outcome && (node.kind === 'outcome' || !node.trigger)) return `产出：${node.outcome}`
  if (node.trigger) return `触发：${node.trigger}`
  return ''
}

export interface CardData extends Record<string, unknown> {
  module: PipelineNode
  summary?: Rollup
  open: (id: string) => void
  navigate: (id: string) => void
  tree: boolean
}

// Keep the entire card within the tree's 175px row pitch even when both
// direct and descendant activity are present. Full text lives in the drawer.
export function cardLayout(node: PipelineNode, summary?: Rollup) {
  const content = 60 + (node.module_path ? 16 : 0) + (preview(node) ? 16 : 0)
  const own = node.assignee?.trim() ? (node.current_task ? 42 : 24) : 0
  const child = summary ? (summary.active.length ? 48 : 26) : 0
  const compact = content + own + child > 164
  const base = content + (compact ? 24 : own) + child
  // Approximate CJK characters as two columns when reserving a second title line.
  const wrap = base <= 143 && node.title.replace(/[^\x00-\x7f]/g, 'xx').length > 24
  return { width: 240, height: base + (wrap ? 21 : 0), compact, wrap }
}

function Bubble({ summary }: { summary: Rollup }) {
  const names = [...new Set(summary.active.map(({ node }) => node.assignee?.trim()).filter(Boolean))]
  return (
    <span className="bubble flex items-center gap-1.5" title={names.join('、')}>
      <span className="lamp shrink-0" />
      <span className="truncate">{names.length > 1 ? `内部：${names[0]} +${names.length - 1}` : `内部施工${names.length ? `：${names[0]}` : ''}`}</span>
      <span className="ml-auto shrink-0">{summary.active.length} 处活跃</span>
      {summary.blocked > 0 && <strong className="shrink-0">{summary.blocked} 处卡点</strong>}
    </span>
  )
}

export function NodeCard({ data, selected }: { data: CardData; selected: boolean }) {
  const { module: node, summary, open, navigate, tree } = data
  const { id, title, layer, status, kind = 'module', module_path, current_task, detail } = node
  const agent = node.assignee?.trim()
  const errors = node.error_cases?.length ?? 0
  const text = preview(node)
  const { compact, wrap } = cardLayout(node, summary)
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
        data-status={status} data-selected={selected} data-compact={compact}>
        <button type="button" className="inspect flex min-h-0 w-full flex-1 flex-col text-left" aria-expanded={selected}
          onClick={event => {
            // Don't let opening the inspector move the card between clicks.
            if (!summary || !event.detail) return open(id)
            clearTimeout(timer.current)
            timer.current = window.setTimeout(() => open(id), 280)
          }} onBlur={() => clearTimeout(timer.current)} onDoubleClick={drill}>
          <span className="module-body w-full flex-1">
            <span className="module-meta flex items-center gap-1.5">
              <KindBadge kind={kind} />
              {!tree && layer && <span className="truncate" title={layer}>{layer}</span>}
              <span className="ml-auto" />
              {errors > 0 && <span className="error-count"><TriangleAlert size={12} />{errors} 种报错</span>}
              {detail.blocker && <span title={detail.blocker} className="text-red-600"><TriangleAlert size={14} aria-label="存在卡点" /></span>}
              <span className="lamp shrink-0" style={{ background: statuses[status].color }}
                title={statuses[status].text} aria-label={statuses[status].text} />
            </span>
            <span className={`module-title ${wrap ? 'line-clamp-2' : 'block truncate'}`} title={title}>{title}</span>
            {module_path && <code className="module-path block truncate" title={module_path}>{module_path}</code>}
            {text && <span className="node-preview block truncate" title={text}>{text}</span>}
          </span>
          {agent && (
            <span className="agent-strip block w-full" style={agentStyle(agent)}>
              <Agent name={agent} status={status} />
              {current_task && <span className="block truncate" title={current_task}>{current_task}</span>}
            </span>
          )}
          {summary && summary.active.length > 0 && <Bubble summary={summary} />}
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
