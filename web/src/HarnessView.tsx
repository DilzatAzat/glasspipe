import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  CodeXml,
  Coins,
  GitBranch,
  MapPin,
  Boxes,
  Route,
  Layers,
  Trash2,
} from 'lucide-react'
import { CodePreview, CopyButton } from './CodePreview'
import { title as nodeTitle } from './model'
import type { MacroPhase, PipelineBoard, RunSpan, SnapshotPayload } from './pipeline'
import {
  RUN_STATUS_LABELS,
  SPAN_STATUS_LABELS,
  TOOL_KIND_LABELS,
  formatDuration,
  formatRelativeTime,
  isSpanLinked,
  activityLabel,
  focusPhase,
  linked,
  moduleKey,
  phaseStatus,
  type WorkRun,
  runDurationMs,
  sortSpans,
} from './runs'
import { api, type BoardActions } from './useBoards'

interface Props {
  snapshot: SnapshotPayload
  actions: BoardActions
  selectedRunId?: string
  onSelectRun: (runId: string) => void
  runs: WorkRun[]
  onHighlightRun: (
    run: WorkRun,
    boardId: string,
    nodeId?: string,
    intervene?: boolean,
    phaseId?: string,
  ) => void
}

function HarnessEmpty({ snapshot }: { snapshot: SnapshotPayload }) {
  const agents = snapshot.live_activity?.active_agents ?? []
  const httpSnippet = [
    `# 1. 开始一次运行`,
    `RUN_ID=$(curl -sS -X POST "${api}/api/runs" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"harness":"My Harness","title":"端到端校验","trigger":"手动触发"}' \\`,
    `  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.run.id)")`,
    ``,
    `# 2. 上报每一步工具调用`,
    `curl -sS -X POST "${api}/api/runs/$RUN_ID/spans" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"tool_kind":"http","tool_name":"POST /api/check","title":"校验接口响应","decision_reason":"命中公开入口分支","status":"ok","duration_ms":380}'`,
    ``,
    `# 3. 结束运行`,
    `curl -sS -X POST "${api}/api/runs/$RUN_ID/finish" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"status":"ok","summary":"全部检查通过"}'`,
  ].join('\n')

  const mcpSnippet = [
    `# 在接入 Glasspipe MCP (${api}/mcp) 的 Agent / Harness 中依次调用：`,
    `1. start_run({ harness: "回归测试", title: "发版前回归", trigger: "手动触发" })`,
    `2. record_span({ run_id, tool_kind: "browser", tool_name: "Playwright.click", title: "打开上传页", decision_reason: "验证主流程入口", status: "ok", duration_ms: 420 })`,
    `3. finish_run({ run_id, status: "ok", summary: "主链路全部通过" })`,
  ].join('\n')

  return (
    <section className="harness-empty" aria-label="工作白盒接入引导">
      <div className="harness-empty-head">
        <span className="harness-empty-icon">
          <Activity size={24} />
        </span>
        <h1>等第一份工作记录</h1>
        <p>在项目目录用 Claude Code 或 Codex 开始工作，这里会自动显示工作阶段和涉及的模块。</p>
        {!!agents.length && <p>已检测到 {agents.map((a) => a.agent).join(' / ')}，等待工作开始。</p>}
      </div>
      <details className="work-details">
        <summary>接入自己的自动化流程</summary>
        {['HTTP', 'MCP'].map((name, i) => (
          <div className="harness-snippet" key={name}>
            <div className="harness-snippet-bar">
              {name} 上报示例
              <CopyButton label="复制示例" text={i ? mcpSnippet : httpSnippet} />
            </div>
            <pre>{i ? mcpSnippet : httpSnippet}</pre>
          </div>
        ))}
      </details>
    </section>
  )
}

function SpanCard({
  span,
  boards,
  isDemo,
  projectRequest,
  onLocate,
}: {
  span: RunSpan
  boards: Record<string, PipelineBoard>
  isDemo: boolean
  projectRequest: BoardActions['projectRequest']
  onLocate: (boardId: string, nodeId: string) => void
}) {
  const [ioOpen, setIoOpen] = useState(span.status === 'error')
  const [ioTouched, setIoTouched] = useState(false)
  const [codeOpen, setCodeOpen] = useState(false)
  const [selectedFile, setSelectedFile] = useState('')
  const [line, setLine] = useState<number>()

  useEffect(() => {
    if (span.status === 'error' && !ioTouched) setIoOpen(true)
  }, [span.status, ioTouched])

  const linked = isSpanLinked(boards, span)
  const linkedBoard = linked && span.board_id ? boards[span.board_id] : undefined
  const linkedNode = linkedBoard?.nodes.find((n) => n.id === span.node_id)
  const files = !isDemo && span.files?.length ? span.files : []
  const activeFile = files.includes(selectedFile) ? selectedFile : files[0]
  const hasIo = !!(span.input_summary || span.output_summary)
  const duration = formatDuration(span.duration_ms)
  const kindLabel = TOOL_KIND_LABELS[span.tool_kind] ?? TOOL_KIND_LABELS.other
  const statusLabel = SPAN_STATUS_LABELS[span.status] ?? span.status

  return (
    <li className={`span-item status-${span.status}`}>
      <div className="span-rail" aria-hidden="true">
        <span className={`span-seq status-${span.status}`}>#{span.seq}</span>
      </div>
      <article className={`span-card status-${span.status}`}>
        <div className="span-head">
          <div className="span-head-left">
            <span className={`tool-pill tool-${span.tool_kind}`}>{kindLabel}</span>
            <code className="tool-name" title={span.tool_name}>
              {span.tool_name}
            </code>
            {span.stage && <span className="span-stage">{span.stage}</span>}
          </div>
          <div className="span-head-right">
            {duration && (
              <span className="span-metric" title="耗时">
                <Clock size={13} />
                {duration}
              </span>
            )}
            {span.cost_label && (
              <span className="span-metric" title="成本">
                <Coins size={13} />
                {span.cost_label}
              </span>
            )}
            <span className={`status-pill status-${span.status}`}>
              {span.status === 'running' && <span className="run-dot running" aria-hidden="true" />}
              {statusLabel}
            </span>
          </div>
        </div>

        <h3 className="span-title">{span.title}</h3>

        {span.decision_reason && (
          <div className="span-decision">
            <GitBranch size={14} aria-hidden="true" />
            <span>
              <strong>分支判断：</strong>
              {span.decision_reason}
            </span>
          </div>
        )}

        {hasIo && (
          <div className="span-io">
            <button
              type="button"
              className="span-io-toggle"
              aria-expanded={ioOpen}
              onClick={() => {
                setIoTouched(true)
                setIoOpen((open) => !open)
              }}
            >
              {ioOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {ioOpen ? '收起输入 / 输出' : '查看输入 / 输出'}
            </button>
            {ioOpen && (
              <div className="span-io-body">
                {span.input_summary && (
                  <div className="span-io-block">
                    <span className="span-io-label">输入</span>
                    <pre>{span.input_summary}</pre>
                  </div>
                )}
                {span.output_summary && (
                  <div className="span-io-block">
                    <span className="span-io-label">输出</span>
                    <pre>{span.output_summary}</pre>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {(linked || files.length > 0) && (
          <div className="span-actions">
            {linked && span.board_id && span.node_id && (
              <button
                type="button"
                className="span-action-link"
                title={linkedNode ? `定位到 ${linkedBoard?.title} › ${nodeTitle(linkedNode)}` : '在图上定位'}
                onClick={() => onLocate(span.board_id!, span.node_id!)}
              >
                <MapPin size={14} />
                在图上定位
                {linkedNode && <small>· {nodeTitle(linkedNode)}</small>}
                <ArrowRight size={13} />
              </button>
            )}
            {files.length > 0 && (
              <button
                type="button"
                className="span-action-code"
                aria-expanded={codeOpen}
                onClick={() => setCodeOpen((open) => !open)}
              >
                <CodeXml size={14} />
                {codeOpen ? '收起源码' : '看源码'}
                {!codeOpen && <ChevronRight size={14} />}
              </button>
            )}
          </div>
        )}

        {codeOpen && activeFile && (
          <div className="span-code">
            {files.length > 1 && (
              <select
                aria-label="选择步骤关联文件"
                value={activeFile}
                onChange={(e) => {
                  setSelectedFile(e.target.value)
                  setLine(undefined)
                }}
              >
                {files.map((filePath) => (
                  <option key={filePath} value={filePath}>
                    {filePath}
                  </option>
                ))}
              </select>
            )}
            <CodePreview
              key={`${activeFile}:${line ?? ''}`}
              target={{ path: activeFile }}
              explicitLine={line}
              onLine={setLine}
              projectRequest={projectRequest}
            />
          </div>
        )}
      </article>
    </li>
  )
}

function Status({ run }: { run: WorkRun }) {
  return (
    <span className={`status-pill status-${run.status}`}>
      <span className={`run-dot ${run.status}`} />
      {RUN_STATUS_LABELS[run.status]}
    </span>
  )
}

function DeleteRun({ run, actions }: { run: WorkRun; actions: BoardActions }) {
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function remove() {
    setBusy(true)
    try {
      await actions.deleteRun(run.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="harness-delete">
      {error && (
        <span className="danger" role="alert">
          {error}
        </span>
      )}
      {confirm ? (
        <>
          <button className="btn danger-btn" disabled={busy} onClick={remove}>
            确认删除
          </button>
          <button className="btn" disabled={busy} onClick={() => setConfirm(false)}>
            取消
          </button>
        </>
      ) : (
        <button
          title="删除工作记录"
          aria-label="删除工作记录"
          className="quiet-delete"
          onClick={() => setConfirm(true)}
        >
          <Trash2 size={15} />
        </button>
      )}
    </div>
  )
}

function PhaseStep({ phase, active, select }: { phase: MacroPhase; active: boolean; select: () => void }) {
  return (
    <button className="phase-step" aria-pressed={active} onClick={select}>
      <span className="phase-top">
        <span className={`phase-number status-${phase.status}`}>{phase.seq}</span>
        <span className={`phase-status status-${phase.status}`}>
          <span className={`run-dot ${phase.status}`} />
          {phaseStatus[phase.status]}
        </span>
      </span>
      <strong>{phase.title}</strong>
      <span className="phase-summary" title={phase.summary}>
        {phase.summary}
      </span>
      <span className="phase-chips">
        {phase.modules.slice(0, 2).map((m) => (
          <span key={moduleKey(m)} title={m.title}>
            {m.title}
          </span>
        ))}
        {phase.modules.length > 2 && <small>+{phase.modules.length - 2}</small>}
      </span>
    </button>
  )
}

type DetailProps = Pick<Props, 'snapshot' | 'actions' | 'onHighlightRun'> & { run: WorkRun }
function PhaseDetail({ run, phase, snapshot, actions, onHighlightRun }: DetailProps & { phase: MacroPhase }) {
  const [open, setOpen] = useState(false)
  const spanIds = new Set(phase.span_ids)
  const spans = sortSpans(run.spans.filter((s) => spanIds.has(s.id)))
  return (
    <section className="phase-detail">
      <div className="work-section-title">
        <h2>涉及模块</h2>
        <span>从这里干涉当前工作</span>
      </div>
      <div className="work-modules">
        {phase.modules.map((m) => {
          const valid = linked(snapshot.boards, m),
            journey = m.dimension === 'journey'
          const Icon = journey ? Route : Boxes
          return (
            <article key={moduleKey(m)} className="work-module">
              <div className="module-id">
                <span className={`module-icon ${m.dimension}`}>
                  <Icon size={21} />
                </span>
                <div>
                  <h3>{m.title}</h3>
                  <small>{journey ? '用户全流程' : '系统架构'}</small>
                </div>
              </div>
              <div className="module-progress">
                <span data-activity={m.activity}>{activityLabel(m, phase)}</span> · 触发 {m.span_count} 次
              </div>
              <div className="module-actions">
                {valid ? (
                  <>
                    {!snapshot.is_demo && (
                      <button
                        className="primary"
                        onClick={() => onHighlightRun(run, m.board_id, m.node_id, true, phase.id)}
                      >
                        干涉此模块 <ArrowRight size={15} />
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => onHighlightRun(run, m.board_id, m.node_id, false, phase.id)}
                    >
                      <MapPin size={15} />
                      看位置
                    </button>
                    {snapshot.is_demo && <small>示例只读</small>}
                  </>
                ) : (
                  <small>该模块已不在当前地图中</small>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {!phase.modules.length && <p className="work-placeholder">这个阶段还没有关联到地图上的模块。</p>}
      <details className="work-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>查看底层执行明细（{spans.length} 条工具调用，仅排障时展开）</summary>
        {open && (
          <ol className="glass-timeline">
            {spans.map((span) => (
              <SpanCard
                key={span.id}
                span={span}
                boards={snapshot.boards}
                isDemo={snapshot.is_demo}
                projectRequest={actions.projectRequest}
                onLocate={(board, node) => onHighlightRun(run, board, node, false, phase.id)}
              />
            ))}
          </ol>
        )}
      </details>
    </section>
  )
}
function WorkDetail(props: DetailProps) {
  const { run, snapshot, actions, onHighlightRun } = props
  const [selected, select] = useState<string>()
  const phase = run.phases.find((p) => p.id === selected) ?? focusPhase(run.phases)
  const duration = formatDuration(runDurationMs(run))
  const targets = run.touched_modules.filter((m) => linked(snapshot.boards, m))
  const counts = new Map<string, number>()
  for (const m of targets) counts.set(m.board_id, (counts.get(m.board_id) ?? 0) + 1)
  const primary = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
  return (
    <section className="harness-detail" aria-label="工作概览">
      <div className="work-overview">
        <div className="overview-main">
          <div className="work-owner">
            <strong>{run.harness}</strong>
            <Status run={run} />
            {!snapshot.is_demo && run.source !== 'session' && <DeleteRun run={run} actions={actions} />}
          </div>
          <h1>{run.macro_summary}</h1>
          <div className="work-metrics">
            <span>
              <Layers size={15} />
              {run.touched_modules.length} 个模块
            </span>
            {duration && (
              <span>
                <Clock size={15} />
                耗时 {duration}
              </span>
            )}
            {run.total_cost_label && (
              <span>
                <Coins size={15} />
                成本 {run.total_cost_label}
              </span>
            )}
          </div>
        </div>
        {primary && (
          <button className="primary" onClick={() => onHighlightRun(run, primary)}>
            在地图上查看全部影响模块 <ArrowRight size={16} />
          </button>
        )}
      </div>
      {!!run.phases.length && phase ? (
        <>
          <div className="work-section-title">
            <h2>工作阶段</h2>
            <span>选择阶段查看相关模块</span>
          </div>
          <div className="phase-track" data-count={run.phases.length}>
            {run.phases.map((p) => (
              <PhaseStep key={p.id} phase={p} active={p.id === phase.id} select={() => select(p.id)} />
            ))}
          </div>
          <PhaseDetail key={phase.id} {...props} phase={phase} />
        </>
      ) : (
        <p className="work-placeholder">
          {run.status === 'running' ? '工作已开始，等待第一个阶段…' : '这份工作没有记录阶段。'}
        </p>
      )}
    </section>
  )
}

export function HarnessView({ snapshot, actions, runs, selectedRunId, onSelectRun, onHighlightRun }: Props) {
  const active = runs.find((r) => r.id === selectedRunId) ?? runs[0]
  if (!active) return <HarnessEmpty snapshot={snapshot} />
  return (
    <div className="harness-shell">
      <aside className="harness-list" aria-label="工作记录">
        <div className="harness-list-head">
          <h2>工作记录</h2>
          <span className="harness-count">{runs.length}</span>
        </div>
        <div className="harness-list-items">
          {runs.map((run) => (
            <button
              key={run.id}
              className="run-item"
              aria-pressed={active === run}
              onClick={() => onSelectRun(run.id)}
            >
              <span className="run-item-top">
                <strong>{run.harness}</strong>
                <Status run={run} />
              </span>
              <span className="run-item-title">{run.macro_summary}</span>
              <span className="run-item-meta">
                <span>{run.touched_modules.length} 个模块</span>
                <span className="run-item-time">{formatRelativeTime(run.updated_at || run.started_at)}</span>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <WorkDetail key={active.id} run={active} {...{ snapshot, actions, onHighlightRun }} />
    </div>
  )
}
