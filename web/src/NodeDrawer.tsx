import { useEffect, useRef } from 'react'
import { ArrowUpRight, Bot, Clock3, FileCode2, GitBranch, Layers, MousePointerClick, TriangleAlert, X } from 'lucide-react'
import { Status, Agent } from './Status'
import { KindBadge } from './NodeCard'
import type { Rollup } from './hierarchy'
import { Commits, FileList } from './ActivityRadar'
import type { NodeLiveActivity, PipelineNode } from './pipeline'

function Items({ values }: { values?: string[] }) {
  if (!values?.length) return '—'
  return <ul>{values.map((value, i) => <li key={i}>{value}</li>)}</ul>
}

interface Navigation {
  summary?: Rollup
  navigate: (boardId: string, nodeId?: string) => void
}

function Descendants({ summary, navigate }: Navigation) {
  if (!summary) return null
  return (
    <div className="descendants">
      <h4>内部动态 · {summary.boardCount} 个画布 / {summary.nodeCount} 个节点</h4>
      <p>{summary.active.length} 处活跃，{summary.blocked} 处卡点</p>
      {(summary.dirty.size > 0 || summary.recent.size > 0) && (
        <p>内部实时改动 {summary.dirty.size} 文件，近期变更 {summary.recent.size} 文件</p>
      )}
      {summary.active.map(({ board, node }) => (
        <button key={JSON.stringify([board.board_id, node.id])} className="jump"
          onClick={() => navigate(board.board_id, node.id)}>
          <span className="flex items-center gap-2">
            <strong>{node.assignee?.trim() || '未指派'}</strong>
            <Status status={node.status} /><ArrowUpRight size={15} className="shrink-0" />
          </span>
          <span className="block">{board.title} › {node.title}</span>
          {node.current_task && <span className="block">{node.current_task}</span>}
          {node.detail.blocker && <span className="block text-rose-700">{node.detail.blocker}</span>}
        </button>
      ))}
    </div>
  )
}

interface DetailsProps extends Navigation {
  node: PipelineNode
  match?: NodeLiveActivity
}

function Details({ node, match, summary, navigate }: DetailsProps) {
  const { spec, detail, layer, module_path, current_task } = node
  const agent = node.assignee?.trim()
  return (
    <div className="drawer-body min-h-0 overflow-y-auto">
      <KindBadge kind={node.kind} />
      <h2 className="mt-2">{node.title}</h2>
      <p className="mt-1 font-mono text-xs text-slate-500">ID: {node.id}</p>
      {summary && (
        <button className="drawer-drill" onClick={() => navigate(summary.child.board_id)}>
          下钻查看内部细节 <ArrowUpRight size={16} />
        </button>
      )}
      {(node.trigger || node.outcome || (node.kind && node.kind !== 'module')) && (
        <section aria-label="触发与产出">
          <h3><MousePointerClick size={17} />触发与产出</h3>
          <dl className="definition">
            <dt>如何触发</dt><dd>{node.trigger || '未说明'}</dd>
            <dt>预期产出</dt><dd>{node.outcome || '未说明'}</dd>
          </dl>
        </section>
      )}
      {!!node.error_cases?.length && (
        <section aria-label="报错分支明细">
          <h3><TriangleAlert size={16} />报错分支明细（{node.error_cases.length}）</h3>
          <ol className="grid gap-3">
            {node.error_cases.map((error, i) => (
              <li className="error-case" key={i}>
                <dl>
                  <dt>触发条件</dt><dd>{error.condition}</dd>
                  {error.code && <><dt>错误码</dt><dd><code>{error.code}</code></dd></>}
                  <dt>实际界面提示文案</dt><dd><blockquote>{error.message}</blockquote></dd>
                  {error.suggestion && <><dt>处理建议</dt><dd>{error.suggestion}</dd></>}
                </dl>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section aria-label="架构与源码定位">
        <h3><Layers size={17} />架构与源码定位</h3>
        <dl className="definition">
          <dt>所属分层</dt><dd>{layer || '未分层'}</dd>
          <dt>源码路径</dt><dd><code>{module_path || '—'}</code></dd>
          <dt>模块职责</dt><dd><p>{spec.responsibility || '—'}</p></dd>
          <dt>上游输入</dt><dd><Items values={spec.inputs} /></dd>
          <dt>下游输出</dt><dd><Items values={spec.outputs} /></dd>
        </dl>
      </section>
      {match && (
        <section className="local-changes" aria-label="实时本地改动与近期提交">
          <h3><GitBranch size={17} />实时本地改动与近期提交</h3>
          {!!match.agents.length && <p>关联进程（推测）：{match.agents.join('、')}</p>}
          <h4>实时修改 · {match.dirty_files.length}</h4>
          {match.dirty_files.length ? <FileList files={match.dirty_files} /> : <p>无未提交改动</p>}
          {!!match.recent_files.length && <><h4>近期变更</h4><FileList files={match.recent_files} /></>}
          <h4>相关提交 · {match.recent_commits.length}</h4>
          <Commits items={match.recent_commits} />
        </section>
      )}
      <section aria-label="Agent 接手与子树动态" className="activity">
        <h3><Bot size={18} />Agent 接手与子树动态<Status status={node.status} /></h3>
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
        <Descendants summary={summary} navigate={navigate} />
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

export function NodeDrawer({ node, close, summary, navigate, match }: Omit<DetailsProps, 'node'> & { node?: PipelineNode; close: () => void }) {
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
      {node && <Details match={match} node={node} summary={summary} navigate={navigate} key={node.id} />}
    </aside>
  )
}
