import { useEffect, useState } from 'react'
import type { LiveAgentEvent } from './pipeline'

const verbs = { read: '正在读取', edit: '正在编辑', write: '正在写入', command: '正在执行', search: '正在搜索', other: '' }

export function liveText(event: LiveAgentEvent) {
  const file = event.files[0]?.split('/').pop()
  const verb = verbs[event.action]
  const action = file && ['read', 'edit', 'write'].includes(event.action) ? `${verb} ${file}` : event.summary || event.tool
  return `${event.agent} · ${action}`
}

function RelativeTime({ timestamp }: { timestamp: string }) {
  const [, refresh] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => refresh(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 1000))
  const label = seconds < 5 ? '刚刚' : seconds < 60 ? `${seconds} 秒前` : seconds < 3600
    ? `${Math.floor(seconds / 60)} 分钟前` : new Date(timestamp).toLocaleString('zh-CN')
  return <time dateTime={timestamp} title={timestamp}>{label}</time>
}

export function Ticker({ event, text, time }: { event?: LiveAgentEvent; text?: string; time?: boolean }) {
  const label = event ? liveText(event) : text || '实时改动中'
  return (
    <span className="ticker" title={event?.summary || label}>
      <span className="lamp" /><span className="truncate">{label}</span>
      {event && time && <RelativeTime timestamp={event.timestamp} />}
    </span>
  )
}

export function LiveStream({ events }: { events: LiveAgentEvent[] }) {
  return (
    <ol className="stream">
      {events.map(event => (
        <li key={event.id} data-live={event.is_live && ['edit', 'write'].includes(event.action)}>
          <div className="flex flex-wrap items-center gap-2">
            <strong>{event.agent}</strong><span>{event.tool}</span><RelativeTime timestamp={event.timestamp} />
          </div>
          <p>{event.summary}</p>
        </li>
      ))}
    </ol>
  )
}
