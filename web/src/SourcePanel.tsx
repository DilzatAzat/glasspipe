import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PipelineNode, SearchHit } from './pipeline'
import { location, previewKey, type Evidence, type Target } from './anchors'
import type { BoardActions } from './useBoards'
import { CodePreview } from './CodePreview'
import { Button } from './ui'

// A location can carry several queries (for instance a function and an error literal).
// IDs only link trace steps; they do not prove that two queries are equivalent.
const identity = (a: Target) => previewKey(a)
export function SourcePanel({
  files,
  original,
  node,
  hit,
  actions,
  record,
  controls,
}: {
  files: Target[]
  original?: Target
  node: PipelineNode
  hit?: SearchHit
  actions: BoardActions
  record: (data: Evidence) => void
  controls: ReactNode
}) {
  const trace = node.trace ?? []
  const byId = (id?: string) => (id ? files.find((a) => a.anchor_id === id) : undefined)
  const groups = new Map<string, Map<string, Target>>()
  // Keep the literal action beside its function, without borrowing the function's line.
  const linked = original?.anchor_id && byId(original.anchor_id)
  const place = (a: Target) =>
    original && identity(a) === identity(original) && linked && !a.focus_line && a.path === linked.path
      ? location(linked.path, linked.focus_line)
      : location(a.path, a.focus_line)
  for (const a of original ? [original, ...files] : files) {
    const group = groups.get(place(a)) ?? new Map<string, Target>()
    group.set(identity(a), a)
    groups.set(place(a), group)
  }
  const bound = trace.map((step) => byId(step.anchor_id))
  const extras = [...groups.keys()].filter((k) => !bound.some((a) => a && place(a) === k))
  const initial = hit?.trace_index
  const [active, select] = useState(initial != null ? bound[initial] : undefined)
  const [line, jump] = useState<number>()
  const [step, focus] = useState(initial)
  const root = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [visible, show] = useState(!!active)
  useLayoutEffect(() => {
    const el = step != null ? root.current?.querySelector(`[data-step="${step}"]`) : null
    el?.scrollIntoView({ block: 'nearest' })
  }, [step])
  const originalKey = original && previewKey(original)
  const proofKey =
    original && active && identity(original) === identity(active) ? previewKey(original, line) : undefined
  const capture = useCallback(
    (data?: Evidence) => {
      if (data && data.key === proofKey && originalKey) record({ ...data, key: originalKey })
    },
    [record, proofKey, originalKey],
  )
  function open(a: Target, index?: number) {
    const same = active && identity(a) === identity(active)
    if (!same) {
      select(a)
      jump(undefined)
    }
    focus(index)
    show(!same || !visible)
    if (!same || !visible)
      requestAnimationFrame(() => {
        const match = host.current?.querySelector('[data-focus=true]')
        if (match) match.scrollIntoView({ block: 'center' })
        else host.current?.scrollIntoView({ block: 'nearest' })
      })
  }
  function row(k: string, index?: number) {
    const options = [...groups.get(k)!.values()]
    const selected = visible && active && place(active) === k
    return (
      <div key={k} className="source-link">
        {!selected && (
          <code title={k}>
            {[...groups.keys()].some((other) => other !== k && other.split('/').pop() === k.split('/').pop())
              ? k
              : k.split('/').pop()}
          </code>
        )}
        {options.map((a) => (
          <button
            key={identity(a)}
            title={a.symbol || a.text || a.path}
            aria-pressed={!!selected && identity(a) === identity(active!)}
            onClick={() => open(a, index)}
          >
            {options.length === 1
              ? selected
                ? '收起源码'
                : '看源码'
              : a.symbol
                ? `看函数 ${a.symbol}`
                : a.text
                  ? node.error_cases?.some((c) => c.message === a.text)
                    ? '查报错原文'
                    : '看原文'
                  : '看文件'}
          </button>
        ))}
      </div>
    )
  }
  return (
    <section ref={root} className="source-panel">
      <div className="row wrap">
        {original && (
          <Button
            onClick={() => open(original)}
            aria-expanded={visible && !!active && identity(active) === identity(original)}
          >
            看代码 · {groups.size} 处
          </Button>
        )}
        {controls}
      </div>
      {active && (
        <div ref={host} hidden={!visible}>
          <CodePreview
            key={previewKey(active, line)}
            target={active}
            projectRequest={actions.projectRequest}
            explicitLine={line}
            onLine={jump}
            errorCase={!!node.error_cases?.some((c) => c.message === active.text) && !active.symbol}
            onEvidence={capture}
          />
        </div>
      )}
      {!!trace.length && (
        <div className="trace">
          <h3>黑盒透视 · 幕后经过这几步</h3>
          <ol>
            {trace.map((item, i) => {
              const a = bound[i],
                first = a ? bound.findIndex((b) => b && place(b) === place(a)) : -1
              return (
                <li key={i} data-step={i} data-current={step === i}>
                  <span className="trace-number">{i + 1}</span>
                  <div>
                    <small>{item.stage}</small>
                    <strong>{item.title}</strong>
                    {item.detail &&
                      (item.detail.length > 42 ? (
                        <details open={step === i}>
                          <summary>查看详情</summary>
                          {item.detail}
                        </details>
                      ) : (
                        <p>{item.detail}</p>
                      ))}
                    {a &&
                      (first === i ? (
                        row(place(a), i)
                      ) : (
                        <button onClick={() => open(a, i)}>查看第 {first + 1} 步同处代码</button>
                      ))}
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      )}
      {extras.length === 1
        ? row(extras[0])
        : extras.length > 1 && (
            <details>
              <summary>其他位置 {extras.length}</summary>
              {extras.map((k) => row(k))}
            </details>
          )}
    </section>
  )
}
