import type { CSSProperties } from 'react'
import { statuses, type NodeStatus } from './pipeline'

export function Status({ status }: { status: NodeStatus }) {
  return (
    <span className="status" data-status={status}>
      <span className="lamp" style={{ backgroundColor: statuses[status].color }} />
      {statuses[status].text}
    </span>
  )
}

const actions = { todo: '已接手', in_progress: '正在施工', blocked: '排查卡点', done: '已完成' }

// Keep an agent's identity stable across boards, independently of module status.
export function agentStyle(name: string): CSSProperties {
  const key = name.toLowerCase()
  const hash = Array.from(key).reduce((n, char) => (n * 31 + char.charCodeAt(0)) >>> 0, 0)
  const hue = key.includes('claude') ? 24 : key.includes('codex') ? 222 : (hash % 167) + 105
  const lightness = hue >= 105 && hue < 195 ? 27 : 39
  return { '--agent': `hsl(${hue} 75% ${lightness}%)` } as CSSProperties
}

export function Agent({ name, status }: { name: string; status: NodeStatus }) {
  return (
    <span className="agent flex min-w-0 items-center gap-2" data-status={status} style={agentStyle(name)}>
      <span className="lamp shrink-0" />
      <strong className="truncate" title={name}>{name}</strong>
      <span className="shrink-0">{actions[status]}</span>
    </span>
  )
}
