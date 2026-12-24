import { useEffect, useRef } from 'react'
import { Clock3, FileCode2, TriangleAlert, X } from 'lucide-react'
import { Status, Assignee } from './Status'
import type { PipelineNode } from './pipeline'

function Items({ values }: { values?: string[] }) {
  if (!values?.length) return '—'
  return <ul>{values.map((value, i) => <li key={i}>{value}</li>)}</ul>
}

function Details({ node }: { node: PipelineNode }) {
  const { spec, detail } = node
  return (
    <div className="drawer-body min-h-0 overflow-y-auto">
      <section>
        <h2 id="node-name">{node.title}</h2>
        <p className="mt-1 font-mono text-xs text-slate-500">ID: {node.id}</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Status status={node.status} />
          <span className="sr-only">负责人</span><Assignee name={node.assignee} />
        </div>
      </section>
      {detail.blocker && (
        <div role="alert" className="blocker">
          <h3 className="flex items-center gap-2"><TriangleAlert size={16} />当前卡点</h3>
          <p>{detail.blocker}</p>
        </div>
      )}
      <section>
        <h3>职责与输入输出</h3>
        <p>{spec.responsibility || '暂未填写职责'}</p>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt>输入</dt><dd><Items values={spec.inputs} /></dd>
          <dt>输出</dt><dd><Items values={spec.outputs} /></dd>
        </dl>
      </section>
      <section>
        <h3>实现总结</h3>
        <p>{detail.summary || '暂无实现总结'}</p>
      </section>
      <section>
        <h3>改动文件</h3>
        {detail.files_changed?.length ? (
          <ul className="grid gap-1.5">
            {detail.files_changed.map((file, i) => (
              <li key={i} className="flex items-start gap-2 rounded-md bg-slate-50 px-2.5 py-2">
                <FileCode2 size={15} className="mt-0.5 shrink-0 text-slate-500" />
                <code className="text-xs leading-5">{file}</code>
              </li>
            ))}
          </ul>
        ) : '暂无改动文件'}
      </section>
      <footer className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Clock3 size={14} />最近更新
        <time dateTime={node.updated_at} title={node.updated_at}>
          {new Date(node.updated_at).toLocaleString('zh-CN', { hour12: false })}
        </time>
      </footer>
    </div>
  )
}

export function NodeDrawer({ node, close }: { node?: PipelineNode; close: () => void }) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!node) return
    const previous = document.activeElement
    panel.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (previous instanceof HTMLElement && document.activeElement === panel.current) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [node?.id, close])

  return (
    <aside className="drawer absolute inset-y-0 right-0 flex flex-col bg-white" tabIndex={-1}
      aria-label="节点详情" inert={!node} ref={panel}>
      <div className="drawer-heading flex items-center justify-between">
        节点详情
        <button className="icon-button" onClick={close} aria-label="关闭详情"><X size={18} /></button>
      </div>
      {node && <Details node={node} key={node.id} />}
    </aside>
  )
}
