import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, Bot, Clock3, FileCode2, GitBranch, Layers, MousePointerClick, TriangleAlert, Workflow } from 'lucide-react'
import { Status, Agent } from './Status'
import { KindBadge } from './NodeCard'
import { latestLive, touched, type Rollup } from './hierarchy'
import { Commits, FileList } from './ActivityRadar'
import type { NodeLiveActivity, PipelineBoard, PipelineNode } from './pipeline'
import { LiveStream, Ticker } from './LiveStream'
import { AiCommandBox, type CommandContext } from './AiCommandBox'
import { CodePreview, sourcePaths } from './CodePreview'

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
      {summary.active.map(({ board, node, match }) => (
        <button key={JSON.stringify([board.board_id, node.id])} className="jump"
          onClick={() => navigate(board.board_id, node.id)}>
          <span className="flex items-center gap-2">
            <strong>{node.assignee?.trim() || match?.agents[0] || '未指派'}</strong>
            <Status status={node.status} /><ArrowUpRight size={15} className="shrink-0" />
          </span>
          <span className="block">{board.title} › {node.title}</span>
          {touched(match) && <Ticker event={latestLive(match?.live_events)} />}
          {node.current_task && <span className="block">{node.current_task}</span>}
          {node.detail.blocker && <span className="block text-rose-700">{node.detail.blocker}</span>}
        </button>
      ))}
    </div>
  )
}

export interface InspectorProps extends Navigation, CommandContext {
  match?: NodeLiveActivity
  graphMode?: boolean
}

function Connections({ board, node, navigate }: Navigation & { board: PipelineBoard; node: PipelineNode }) {
  const nodes = new Map(board.nodes.map(item => [item.id, item]))
  const edges = board.edges.filter(e => (e.source === node.id || e.target === node.id) && nodes.has(e.source) && nodes.has(e.target))
  if (!edges.length) return null
  return (
    <section aria-label="上下游调用">
      <h3><Workflow size={17} />上下游调用</h3>
      <div className="flex flex-wrap gap-2">
        {edges.map(edge => {
          const incoming = edge.target === node.id
          const other = nodes.get(incoming ? edge.source : edge.target)!
          const Arrow = incoming ? ArrowLeft : ArrowRight
          return (
            <button className="flow-chip" data-incoming={incoming} key={edge.id} onClick={() => navigate(board.board_id, other.id)}>
              <Arrow size={14} /><span>{incoming ? '来自' : '流向'}：{other.title}{edge.label && ` (${edge.label})`}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function NodeInspector(props: InspectorProps) {
  const { node, match, summary, navigate, path, graphMode } = props
  const { spec, detail, layer, current_task } = node
  const agent = node.assignee?.trim()
  const [file, setFile] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  function jump(selector: string) {
    panel.current?.querySelector(selector)?.scrollIntoView({ block: 'start' })
  }
  return (
    <div ref={panel} className="drawer-body min-h-0 overflow-y-auto">
      <nav className="inspector-nav" aria-label="工作台导航">
        <button onClick={() => panel.current?.scrollTo({ top: 0 })}>详情</button>
        <button onClick={() => jump('.code-section')}>源码</button>
        <button onClick={() => jump('.command')}>指挥 AI</button>
        <button onClick={() => jump('.local-changes, .activity')}>
          {(touched(match) || !!summary?.touched) && <span className="signal lamp" data-signal="dirty" />}动态
        </button>
      </nav>
      <div className="node-heading">
        <div className="inspector-path">
          {path.map(board => <button key={board.board_id} onClick={() => navigate(board.board_id)}>{board.title}</button>)}
        </div>
        <div className="flex items-center gap-2"><KindBadge kind={node.kind} /><Status status={node.status} /></div>
        <h2 className="mt-2">{node.title}</h2>
        <p className="mt-1 font-mono text-xs text-slate-500">ID: {node.id}</p>
        {graphMode && summary && (
          <button className="drawer-drill" onClick={() => navigate(summary.child.board_id)}>
            下钻查看内部细节 <ArrowUpRight size={16} />
          </button>
        )}
      </div>
      <div className="inspector-grid">
        <div className="min-w-0">
          <Connections board={path.at(-1)!} node={node} navigate={navigate} />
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
          <section aria-label="模块架构">
            <h3><Layers size={17} />模块架构</h3>
            <dl className="definition">
              <dt>所属分层</dt><dd>{layer || '未分层'}</dd>
              <dt>模块职责</dt><dd><p>{spec.responsibility || '—'}</p></dd>
              <dt>上游输入</dt><dd><Items values={spec.inputs} /></dd>
              <dt>下游输出</dt><dd><Items values={spec.outputs} /></dd>
            </dl>
          </section>
        </div>
        <div className="min-w-0">
          <CodePreview paths={sourcePaths(node)} onPreview={setFile} />
          <AiCommandBox {...props} file={file} />
          {match && (
            <section className="local-changes" aria-label="实时本地改动与近期提交">
              <h3><GitBranch size={17} />实时本地改动与近期提交</h3>
              {!!match.live_events?.length && <><h4>实时操作流</h4><LiveStream events={match.live_events} /></>}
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
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Clock3 size={14} />最近更新
        <time dateTime={node.updated_at} title={node.updated_at}>
          {new Date(node.updated_at).toLocaleString('zh-CN', { hour12: false })}
        </time>
      </footer>
    </div>
  )
}
