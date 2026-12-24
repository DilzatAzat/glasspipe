import { Bot } from 'lucide-react'
import { statuses, type NodeStatus } from './pipeline'

export function Status({ status }: { status: NodeStatus }) {
  return (
    <span className="status" data-status={status}>
      <span className="lamp" style={{ backgroundColor: statuses[status].color }} />
      {statuses[status].text}
    </span>
  )
}

export function Assignee({ name }: { name?: string | null }) {
  return (
    <span className="assignee inline-flex min-w-0 items-center gap-1.5" title={name || undefined}>
      <Bot size={16} className="shrink-0" aria-hidden />
      <span>{name || '未分配'}</span>
    </span>
  )
}
