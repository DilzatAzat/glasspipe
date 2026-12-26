import {
  ArrowUpRight,
  Box,
  PackageOpen,
  GitFork,
  MousePointerClick,
  PanelsTopLeft,
  TriangleAlert,
} from 'lucide-react'
import { ModulePorts } from './Architecture'
import type { NodeKind, PipelineBoard, PipelineNode } from './pipeline'
import type { Signal } from './hierarchy'

export const kinds = {
  module: { label: '模块', icon: Box },
  page: { label: '页面', icon: PanelsTopLeft },
  action: { label: '交互', icon: MousePointerClick },
  branch: { label: '分支', icon: GitFork },
  outcome: { label: '产出', icon: PackageOpen },
  error: { label: '异常返回', icon: TriangleAlert },
}

export function KindBadge({ kind = 'module' }: { kind?: NodeKind }) {
  const { label, icon: Icon } = kinds[kind]
  return (
    <span className="kind-badge" data-kind={kind}>
      <Icon size={13} />
      {label}
    </span>
  )
}

export function preview(node: PipelineNode) {
  const first = node.error_cases?.[0]
  if (node.kind === 'error' && first) return [first.code, first.message].filter(Boolean).join(' · ')
  if (node.outcome && (node.kind === 'outcome' || !node.trigger)) return `产出：${node.outcome}`
  if (node.trigger) return `触发：${node.trigger}`
  return first?.message ?? ''
}

export function Signals({ items, compact = false }: { items?: Set<Signal>; compact?: boolean }) {
  if (!items?.size) return null
  const priority: Signal[] = ['定位失效', '编辑中', '待核对', '未提交改动', '有备忘']
  const visible = priority.filter((s) => items.has(s))
  return (
    <span className="signals" title={[...items].join(' / ')}>
      {(compact ? visible.slice(0, 1) : visible).map((s) => (
        <span key={s} data-signal={s} aria-label={s}>
          {compact ? '' : s}
        </span>
      ))}
    </span>
  )
}

export interface CardData extends Record<string, unknown> {
  module: PipelineNode
  child?: PipelineBoard
  signals?: Set<Signal>
  open: (id: string) => void
  navigate: (boardId: string) => void
}

export function NodeCard({ data, selected }: { data: CardData; selected?: boolean }) {
  const { module: node, child, signals, open, navigate } = data
  return (
    <div className="graph-card" data-selected={selected} onDoubleClick={() => child && navigate(child.board_id)}>
      <ModulePorts />
      <div className="row">
        <KindBadge kind={node.kind} />
        <Signals items={signals} compact />
      </div>
      <button onClick={() => open(node.id)}>
        <strong>{node.title}</strong>
        <span>{preview(node) || node.anchors?.[0]?.path}</span>
      </button>
      {child && (
        <button className="link nodrag" onClick={() => navigate(child.board_id)}>
          展开行为路线 <ArrowUpRight size={14} />
        </button>
      )}
    </div>
  )
}
