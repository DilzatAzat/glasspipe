import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Copy, Folder, TriangleAlert } from 'lucide-react'
import type { FileReadResponse } from './pipeline'
import { location, occurrences, type Evidence, type Target } from './anchors'
import { requestJSON } from './useBoards'

type Entry = { name: string; path: string; kind: 'directory' | 'file'; size?: number }
type Source = FileReadResponse | { kind: 'directory'; path: string; entries: Entry[] }

export function CopyButton({ label, text, disabled }: { label: string; text: string; disabled?: boolean }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    setFeedback('')
  }, [text])
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2400)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('已复制')
    } catch {
      setFeedback('复制失败，请允许剪贴板访问')
    }
  }
  return (
    <button type="button" className="copy-button btn" disabled={disabled} onClick={copy} aria-live="polite">
      {feedback === '已复制' ? <Check size={15} /> : <Copy size={15} />}
      {feedback || label}
    </button>
  )
}

interface Props {
  target: Target
  onEvidence?: (data?: Evidence) => void
  reveal?: boolean
}

export function CodePreview({ target, onEvidence, reveal }: Props) {
  const [history, setHistory] = useState<string[]>([])
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState('')
  const [line, setLine] = useState(target.focus_line)
  const area = useRef<HTMLDivElement>(null)
  const path = history.at(-1) ?? target.path
  const query = new URLSearchParams({ path })
  if (line) query.set('around_line', String(line))
  if (!history.length) {
    if (target.text) query.set('text', target.text)
    if (target.symbol) query.set('symbol', target.symbol)
  }
  const url = `/api/file?${query}`
  const file = source?.kind === 'file' ? source : undefined
  const { lines, warning } = occurrences(history.length ? { path } : target, file)
  const focus = file?.focus_line
  const start = file?.start_line ?? 1
  const notFound = !history.length && !!file && !!(target.text || target.symbol) && !lines.length && !focus
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setSource(undefined)
    requestJSON<Source>(url, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSource(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [url])
  useEffect(() => {
    if (!file || history.length || notFound) {
      onEvidence?.()
      return
    }
    onEvidence?.({ path: file.path, line: focus, warning })
  }, [file, focus, warning, onEvidence, history.length, notFound])
  useEffect(() => {
    const view = area.current
    if (!view) return
    const mark = view.querySelector<HTMLElement>('[data-focus=true]')
    view.scrollTop = mark ? mark.offsetTop - (view.clientHeight - mark.offsetHeight) / 2 : 0
    view.scrollLeft = 0
    if (reveal) view.closest('section')?.scrollIntoView({ block: 'nearest' })
  }, [file, reveal])
  return (
    <div className="source-browser">
      <div className="source-head row wrap">
        {!!history.length && (
          <button
            className="icon-button"
            title="返回上层"
            onClick={() => {
              setHistory(history.slice(0, -1))
              setLine(undefined)
            }}
          >
            <ArrowUp size={15} />
          </button>
        )}
        <code>
          {location(path, focus)}
          {!history.length && target.symbol && <small> · {target.symbol}</small>}
        </code>
        {source && <CopyButton text={location(path, focus)} label={focus ? '复制 path:line' : '复制路径'} />}
      </div>
      {error ? (
        <p className="notice danger" role="alert">
          无法读取源码：{error}
        </p>
      ) : !source ? (
        <p className="empty">读取源码…</p>
      ) : null}
      {source?.kind === 'directory' && (
        <div className="directory">
          {source.entries.map((e) => (
            <button key={e.path} onClick={() => setHistory([...history, e.path])}>
              {e.kind === 'directory' && <Folder size={14} />}
              {e.name}
            </button>
          ))}
          {!source.entries.length && '空目录'}
        </div>
      )}
      {file && (
        <>
          {notFound && <div className="notice">未命中目标原文或符号，请核对源码。</div>}
          {warning && (
            <div className="notice impact">
              <div>
                <TriangleAlert size={14} /> 影响范围提醒：{warning}
              </div>
              <div className="row wrap">
                {lines.map((n) => (
                  <button key={n} aria-pressed={focus === n} onClick={() => setLine(n)}>
                    L{n}
                  </button>
                ))}
              </div>
              {!!target.shared_nodes?.length && (
                <details>
                  <summary>共享此锚点的节点</summary>
                  {target.shared_nodes.map((n) => (
                    <p key={`${n.board_id}:${n.node_id}`}>{n.title}</p>
                  ))}
                </details>
              )}
            </div>
          )}
          <div className="source-meta">
            {file.language}　第 {start}–{file.end_line ?? file.line_count} 行 / 共 {file.line_count} 行
          </div>
          <div className="code-window" ref={area} tabIndex={0} aria-label="只读源码">
            {file.content.split('\n').map((text, i) => (
              <div key={start + i} data-focus={focus === start + i}>
                <span>{start + i}</span>
                {text}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
