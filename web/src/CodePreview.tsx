import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Copy, Folder, TriangleAlert } from 'lucide-react'
import type { FileReadResponse } from './pipeline'
import { location, occurrences, previewKey, type Evidence, type Target } from './anchors'
import type { BoardActions } from './useBoards'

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
  projectRequest: BoardActions['projectRequest']
  explicitLine?: number
  onLine: (line: number) => void
  jump?: number
  errorCase?: boolean
  onEvidence?: (data?: Evidence) => void
  reveal?: boolean
}

export function CodePreview({
  target,
  projectRequest,
  explicitLine,
  onLine,
  jump,
  errorCase,
  onEvidence,
  reveal,
}: Props) {
  const [history, setHistory] = useState<string[]>([])
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState('')
  const [initialFocus] = useState(target.focus_line)
  const line = explicitLine ?? (errorCase ? undefined : initialFocus)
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
  // Only an explicit re-selection (jump), not a new WS anchor object, repeats the lookup.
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
  }, [url, projectRequest, jump])
  useEffect(() => {
    if (!file || history.length) {
      onEvidence?.()
      return
    }
    onEvidence?.({ key, path: file.path, line: focus, warning, notFound: notFound && !partial })
  }, [key, file, focus, warning, onEvidence, history.length, notFound, partial])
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
          <button className="icon-button" title="返回上层" onClick={() => setHistory(history.slice(0, -1))}>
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
          {notFound && (
            <div className="notice">
              {partial
                ? '已读取部分未命中，尚未校验全文'
                : errorCase
                  ? '未在当前文件中找到该报错原文'
                  : '未命中目标原文或符号，请核对源码。'}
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
                  <summary>共享此锚点的节点</summary>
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
