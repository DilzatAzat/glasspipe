import { useState, type ReactNode } from 'react'
import { CodePreview } from './CodePreview'
import { Badge, Button } from './ui'
import type { RunSpan, SnapshotPayload } from './pipeline'
import type { BoardActions } from './useBoards'
import { formatDuration, SPAN_STATUS_LABELS, TOOL_KIND_LABELS, isSpanLinked } from './runs'

function SpanIO({ span }: { span: RunSpan }) {
  if (!span.input_summary && !span.output_summary) return null
  return (
    <details className="span-io" open={span.status === 'error'}>
      <summary>输入 / 输出</summary>
      {span.input_summary && (
        <>
          <small>输入</small>
          <pre>{span.input_summary}</pre>
        </>
      )}
      {span.output_summary && (
        <>
          <small>输出</small>
          <pre>{span.output_summary}</pre>
        </>
      )}
    </details>
  )
}
export function SpanFacts({
  span,
  compact,
  actions,
}: {
  span: RunSpan
  compact?: boolean
  actions?: ReactNode
}) {
  return (
    <article className="span-card" data-compact={compact}>
      <div className="row wrap">
        <strong>#{span.seq}</strong>
        <Badge>{TOOL_KIND_LABELS[span.tool_kind]}</Badge>
        <code>{span.tool_name}</code>
        <Badge tone={span.status}>{SPAN_STATUS_LABELS[span.status]}</Badge>
        <small>{[formatDuration(span.duration_ms), span.cost_label].filter(Boolean).join(' · ')}</small>
      </div>
      <div>
        {span.stage && <small>{span.stage} · </small>}
        {span.title}
      </div>
      {span.decision_reason && <p className="reason">分支原因：{span.decision_reason}</p>}
      <SpanIO span={span} />
      {actions}
    </article>
  )
}
export function SpanActions({
  span,
  snapshot,
  actions,
  locate,
}: {
  span: RunSpan
  snapshot: SnapshotPayload
  actions: BoardActions
  locate: () => void
}) {
  const [open, toggle] = useState(false),
    [selected, select] = useState(''),
    [line, jump] = useState<number>()
  const files = snapshot.is_demo ? [] : (span.files ?? [])
  const path = files.includes(selected) ? selected : files[0]
  return (
    <>
      <div className="row wrap">
        {isSpanLinked(snapshot.boards, span) && <Button onClick={locate}>在图上定位</Button>}
        {path && (
          <Button aria-expanded={open} onClick={() => toggle(!open)}>
            {open ? '收起源码' : '看源码'}
          </Button>
        )}
      </div>
      {open && path && (
        <>
          {files.length > 1 && (
            <select
              aria-label="选择源码文件"
              value={path}
              onChange={(e) => {
                select(e.target.value)
                jump(undefined)
              }}
            >
              {files.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          )}
          <CodePreview
            key={`${path}:${line}`}
            target={{ path }}
            explicitLine={line}
            onLine={jump}
            projectRequest={actions.projectRequest}
          />
        </>
      )}
    </>
  )
}
