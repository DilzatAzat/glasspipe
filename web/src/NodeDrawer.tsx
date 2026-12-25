import { useEffect, useRef } from 'react'
import { Bot, Clock3, FileCode2, Layers, TriangleAlert, X } from 'lucide-react'
import { Status, Agent } from './Status'
import type { PipelineNode } from './pipeline'

function Items({ values }: { values?: string[] }) {
  if (!values?.length) return '—'
  return <ul>{values.map((value, i) => <li key={i}>{value}</li>)}</ul>
}

function Details({ node }: { node: PipelineNode }) {
  const { spec, detail, layer, module_path, current_task } = node
  const agent = node.assignee?.trim()
  return (
    <div className="drawer-body min-h-0 overflow-y-auto">
      <h2>{node.title}</h2>
      <p className="mt-1 font-mono text-xs text-slate-500">ID: {node.id}</p>
      <section aria-label="模块架构定义">
        <h3><Layers size={17} />模块架构定义</h3>
        <dl className="definition">
          <dt>所属分层</dt><dd>{layer || '未分层'}</dd>
          <dt>源码路径</dt><dd><code>{module_path || '—'}</code></dd>
          <dt>模块职责</dt><dd><p>{spec.responsibility || '—'}</p></dd>
          <dt>上游输入</dt><dd><Items values={spec.inputs} /></dd>
          <dt>下游输出</dt><dd><Items values={spec.outputs} /></dd>
        </dl>
      </section>
      <section aria-label="Agent 实时接手动态" className="activity">
        <h3><Bot size={18} />Agent 实时接手动态<Status status={node.status} /></h3>
        <div aria-live="polite">
          {agent ? <Agent name={agent} status={node.status} /> : <p>当前空闲 / 无 Agent 占坑</p>}
          {current_task && <p className="mt-2 font-medium text-slate-800">当前任务：{current_task}</p>}
        </div>
        {detail.blocker && (
          <div role="alert" className="blocker">
            <h4 className="flex items-center gap-2"><TriangleAlert size={16} />当前卡点</h4>
            <p>{detail.blocker}</p>
          </div>
        )}
        <h4>改动总结</h4>
        <p>{detail.summary || '暂无改动总结'}</p>
        <h4>改动文件</h4>
        {detail.files_changed?.length ? (
          <ul className="grid gap-1.5">
            {detail.files_changed.map((file, i) => (
              <li key={i} className="flex items-start gap-2">
                <FileCode2 size={15} className="mt-1 shrink-0 text-slate-500" />
                <code>{file}</code>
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
      aria-label="模块详情" inert={!node} ref={panel}>
      <div className="drawer-heading flex items-center justify-between">
        模块详情
        <button className="icon-button" onClick={close} aria-label="关闭详情"><X size={18} /></button>
      </div>
      {node && <Details node={node} key={node.id} />}
    </aside>
  )
}
