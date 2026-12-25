import { useEffect, useState } from 'react'
import { ArrowUp, Check, ChevronRight, Copy, FileCode2, Folder, X } from 'lucide-react'
import type { PipelineNode } from './pipeline'
import { api } from './useBoards'

type Entry = { name: string; path: string; kind: 'directory' | 'file'; size?: number }
type Source = { path: string; abs_path: string } & (
  | { kind: 'directory'; entries: Entry[] }
  | { kind: 'file'; content: string; language: string; line_count: number; truncated: boolean }
)

export function sourcePaths(node: PipelineNode) {
  const paths = [...(node.module_path || '').split(/[+,]/), ...(node.detail.files_changed ?? [])]
  return [...new Set(paths.map(path => path.trim()).filter(Boolean))]
}

export function CopyButton({ label, text }: { label: string; text: string }) {
  const [feedback, setFeedback] = useState('')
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
    <button type="button" className="copy-button" onClick={copy} aria-live="polite">
      {feedback === '已复制' ? <Check size={15} /> : <Copy size={15} />}{feedback || label}
    </button>
  )
}

export function CodePreview({ paths, onPreview }: { paths: string[]; onPreview: (path: string) => void }) {
  const [history, setHistory] = useState<string[]>([])
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState('')
  const path = history.at(-1)
  useEffect(() => {
    setSource(undefined)
    setError('')
    onPreview('')
    if (!path) return
    const controller = new AbortController()
    async function read(path: string) {
      try {
        const response = await fetch(`${api}/api/file?${new URLSearchParams({ path })}`, {
          signal: controller.signal, cache: 'no-store',
        })
        if (!response.ok) throw new Error(`无法读取此路径（${response.status}），请检查路径或访问权限。`)
        const result: Source = await response.json()
        if (controller.signal.aborted) return
        setSource(result)
        onPreview(result.path)
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '源码读取失败')
      }
    }
    void read(path)
    return () => controller.abort()
  }, [path, onPreview])

  return (
    <section className="code-section" aria-label="源码定位">
      <h3><FileCode2 size={17} />源码定位</h3>
      {paths.length ? <div className="flex flex-wrap gap-2">
        {paths.map(item => (
          <button key={item} className="path-chip" aria-pressed={history[0] === item} onClick={() => setHistory([item])}>
            <code>{item}</code><ChevronRight size={14} />
          </button>
        ))}
      </div> : <p>暂未关联源码路径</p>}
      {path && (
        <div className="source-browser" key={path}>
          <div className="source-head flex flex-wrap items-center gap-1">
            {history.length > 1 && <button className="icon-button" title="返回上层目录" onClick={() => setHistory(history.slice(0, -1))}><ArrowUp size={16} /></button>}
            <code className="min-w-0 flex-1">{source?.path || path}</code>
            <CopyButton label="复制路径" text={source?.path || path} />
            <button className="icon-button" title="关闭源码" onClick={() => setHistory([])}><X size={15} /></button>
          </div>
          {error ? <p role="alert">{error}</p> : !source ? <p>读取中…</p> : source.kind === 'directory' ? (
            <div className="source-entries">
              {!source.entries.length && <p>目录为空</p>}
              {source.entries.map(entry => (
                <button key={entry.path} onClick={() => setHistory([...history, entry.path])}>
                  {entry.kind === 'directory' ? <Folder size={16} /> : <FileCode2 size={16} />}
                  {entry.name}<ChevronRight size={14} className="ml-auto" />
                </button>
              ))}
            </div>
          ) : (
            <>
              <p>{source.language} · {source.line_count} 行 · 只读 {source.truncated && <strong>内容已截断</strong>}</p>
              <pre className="source-code" tabIndex={0}>{source.content.split(/\r?\n/).map((line, i, lines) => (
                i === lines.length - 1 && !line ? null : <span key={i} data-line={i + 1}>{line}{'\n'}</span>
              ))}</pre>
            </>
          )}
        </div>
      )}
    </section>
  )
}
