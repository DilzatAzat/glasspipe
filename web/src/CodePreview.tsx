import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'
import { ArrowUp, Check, Copy, FileCode, Folder, TriangleAlert } from 'lucide-react'
import type { FileReadResponse } from './pipeline'
import { location, occurrences, previewKey, type Evidence, type Target } from './anchors'
import type { BoardActions } from './useBoards'
import { useHost } from './host'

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
    <Button className="copy-button" disabled={disabled} onClick={copy} aria-live="polite">
      {feedback === '已复制' ? <Check size={15} /> : <Copy size={15} />}
      {feedback || label}
    </Button>
  )
}

interface Props {
  target: Target
  projectRequest: BoardActions['projectRequest']
  explicitLine?: number
  onLine: (line: number) => void
  errorCase?: boolean
  onEvidence?: (data?: Evidence) => void
}

export function CodePreview({ target, projectRequest, explicitLine, onLine, errorCase, onEvidence }: Props) {
  const host = useHost()
  const [history, setHistory] = useState<string[]>([])
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState('')
  const [initialFocus] = useState(target.focus_line)
  const line = explicitLine ?? initialFocus
  const key = previewKey(target, explicitLine)
  const area = useRef<HTMLDivElement>(null)
  const path = history.at(-1) ?? target.path
  const query = new URLSearchParams({ path })
  if (!history.length && line) query.set('around_line', String(line))
  if (!history.length) {
    if (target.text) query.set('text', target.text)
    if (target.symbol) query.set('symbol', target.symbol)
  }
  const url = `/api/file?${query}`
  const file = source?.kind === 'file' ? source : undefined
  const { lines, warning } = occurrences(history.length ? { path } : target, file)
  const literal = !history.length && !!target.text && !target.symbol
  const focus = literal ? (line && lines.includes(line) ? line : lines[0]) : file?.focus_line
  const start = file?.start_line ?? 1
  const end = file?.end_line ?? start + (file?.content.split('\n').length ?? 0) - 1
  // Older servers count just the prefix when the byte limit is reached.
  const partial =
    file?.byte_truncated ??
    (file?.truncated &&
      (file.line_count == null ||
        (start === 1 && end === file.line_count) ||
        (target.unverified && !!target.issue)))
  const notFound = !history.length && !!file && !!(target.text || target.symbol) && !lines.length && !focus
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setSource(undefined)
    projectRequest<Source>(url, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSource(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [url, projectRequest])
  useEffect(() => {
    if (!file || history.length) {
      onEvidence?.()
      return
    }
    onEvidence?.({ key, line: focus, notFound: notFound && !partial })
  }, [key, file, focus, onEvidence, history.length, notFound, partial])
  useEffect(() => {
    const view = area.current
    if (!view) return
    const mark = view.querySelector<HTMLElement>('[data-focus=true]')
    const drawer = view.closest<HTMLElement>('.drawer-body')
    if (drawer && mark) {
      const area = drawer.getBoundingClientRect(),
        line = mark.getBoundingClientRect()
      if (line.top < area.top || line.bottom > area.bottom)
        drawer.scrollTop += line.top - area.top - area.height / 2
    } else view.scrollTop = mark ? mark.offsetTop - (view.clientHeight - mark.offsetHeight) / 2 : 0
    view.scrollLeft = 0
  }, [file])
  return (
    <div className="source-browser">
      <div className="source-head row wrap">
        {!!history.length && (
          <button className="icon-button" title="返回上层" onClick={() => setHistory(history.slice(0, -1))}>
            <ArrowUp size={15} />
          </button>
        )}
        <code>
          {location(path, focus)}
          {!history.length && target.symbol && <small> · {target.symbol}</small>}
        </code>
        {source && <CopyButton text={location(path, focus)} label={focus ? '复制位置' : '复制路径'} />}
        {file && host.capabilities.canOpenSource && (
          <Button onClick={() => host.openSource?.(file.path || path, focus ?? line)}>
            <FileCode size={15} />
            在编辑器打开
          </Button>
        )}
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
          {notFound && (
            <div className="notice">
              {partial
                ? '已读取部分未命中，尚未校验全文'
                : errorCase
                  ? '未在当前文件中找到该报错原文'
                  : '未命中目标原文或符号，请确认源码位置。'}
            </div>
          )}
          {warning && (
            <div className="notice impact">
              <div>
                <TriangleAlert size={14} /> 影响范围提醒：{warning}
              </div>
              <div className="row wrap">
                {lines.map((n) => (
                  <button key={n} aria-pressed={focus === n} onClick={() => onLine(n)}>
                    L{n}
                  </button>
                ))}
              </div>
              {!!target.shared_nodes?.length && (
                <details>
                  <summary>共用此处代码的步骤</summary>
                  {target.shared_nodes.map((n) => (
                    <p key={`${n.board_id}:${n.node_id}`}>{n.title}</p>
                  ))}
                </details>
              )}
            </div>
          )}
          <div className="source-meta">
            {file.language}　{end < start ? '空文件' : `第 ${start}–${end} 行`}
            {partial || file.line_count == null ? '（仅显示已读取范围）' : ` / 共 ${file.line_count} 行`}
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
