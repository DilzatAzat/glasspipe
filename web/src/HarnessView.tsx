import { useEffect, useMemo, useState } from 'react'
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
  Radio,
  Terminal,
  Trash2,
} from 'lucide-react'
import { CodePreview, CopyButton } from './CodePreview'
import { title as nodeTitle } from './model'
import type { HarnessRun, PipelineBoard, RunSpan, SnapshotPayload } from './pipeline'
import {
  RUN_STATUS_LABELS,
  SPAN_STATUS_LABELS,
  TOOL_KIND_LABELS,
  formatDuration,
  formatRelativeTime,
  isSpanLinked,
  primaryBoardForRun,
  runDurationMs,
  sortRuns,
  sortSpans,
} from './runs'
import { api, type BoardActions } from './useBoards'

interface Props {
  snapshot: SnapshotPayload
  actions: BoardActions
  selectedRunId?: string
  onSelectRun: (runId: string) => void
  onHighlightRun: (run: HarnessRun, boardId: string, nodeId?: string) => void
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
    `1. start_run({ harness: "AuditBot E2E", title: "发版前回归", trigger: "飞书指令" })`,
    `2. record_span({ run_id, tool_kind: "browser", tool_name: "Playwright.click", title: "打开上传页", decision_reason: "验证主流程入口", status: "ok", duration_ms: 420 })`,
    `3. finish_run({ run_id, status: "ok", summary: "主链路全部通过" })`,
  ].join('\n')

  return (
    <section className="harness-empty" aria-label="运行白盒接入引导">
      <div className="harness-empty-head">
        <span className="harness-empty-icon" aria-hidden="true">
          <Activity size={24} />
        </span>
        <h1>还没有运行记录</h1>
        <p>
          开启运行白盒后，每次 Agent 或测试 Harness 的工具调用、分支判断、耗时与报错都会像玻璃管一样实时透明呈现，并能一键叠加到流程图。
        </p>
      </div>
      <div className="harness-empty-grid">
        <article className="harness-empty-card">
          <div className="harness-empty-kicker">
            <Radio size={16} />
            方式一 · 零配置自动捕获
          </div>
          <h2>本机运行 Claude Code / Codex 自动捕获</h2>
          <p>
            只要在本项目目录启动 Claude Code 或 Codex，Glasspipe 会自动读取本机活跃会话并按时间顺序实时生成透明轨迹，不需要改业务代码或埋点。
          </p>
          <div className="harness-agent-status">
            {agents.length > 0 ? (
              <>
                <span className="run-dot running" aria-hidden="true" />
                已检测到活跃进程：{agents.map((a) => a.agent).join(' / ')}，发起工具调用后将自动出现
              </>
            ) : (
              <>等待本机 Claude Code 或 Codex 在当前项目开始对话…</>
            )}
          </div>
        </article>
        <article className="harness-empty-card harness-empty-card-accent">
          <div className="harness-empty-kicker">
            <Terminal size={16} />
            方式二 · 自定义 Harness 接入
          </div>
          <h2>任意流水线 / E2E / Agent 调 HTTP 或 MCP 上报</h2>
          <p>
            三步接入：<code>start_run</code> → <code>record_span</code> → <code>finish_run</code>
            ，支持传入 <code>files</code> 自动匹配到流程图节点。
          </p>
          <div className="harness-snippet">
            <div className="harness-snippet-bar">
              <span>HTTP 上报示例</span>
              <CopyButton label="复制 HTTP 示例" text={httpSnippet} />
            </div>
            <pre>{httpSnippet}</pre>
          </div>
          <div className="harness-snippet">
            <div className="harness-snippet-bar">
              <span>MCP 工具顺序</span>
              <CopyButton label="复制 MCP 示例" text={mcpSnippet} />
            </div>
            <pre>{mcpSnippet}</pre>
          </div>
        </article>
      </div>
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

export function HarnessView({ snapshot, actions, selectedRunId, onSelectRun, onHighlightRun }: Props) {
  const runs = useMemo(() => sortRuns(snapshot.runs), [snapshot.runs])
  const activeRun = useMemo(
    () => (selectedRunId ? runs.find((r) => r.id === selectedRunId) : undefined) ?? runs[0],
    [runs, selectedRunId],
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  useEffect(() => {
    setConfirmDelete(false)
    setDeleteError('')
  }, [activeRun?.id])

  if (!runs.length || !activeRun) {
    return <HarnessEmpty snapshot={snapshot} />
  }

  const orderedSpans = sortSpans(activeRun.spans)
  const primaryBoardId = primaryBoardForRun(snapshot.boards, activeRun)
  const linkedCount = orderedSpans.filter((sp) => isSpanLinked(snapshot.boards, sp)).length
  const errorCount = orderedSpans.filter((sp) => sp.status === 'error').length
  const canDelete = !snapshot.is_demo && activeRun.source !== 'session'
  const totalDuration = formatDuration(runDurationMs(activeRun))

  async function handleDelete() {
    if (!activeRun || !canDelete) return
    setDeleting(true)
    setDeleteError('')
    try {
      await actions.deleteRun(activeRun.id)
      setConfirmDelete(false)
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : '删除失败，请重试')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="harness-shell">
      <aside className="harness-list" aria-label="运行记录列表">
        <div className="harness-list-head">
          <h2>运行记录</h2>
          <span className="harness-count">{runs.length} 条</span>
        </div>
        <div className="harness-list-items">
          {runs.map((run) => {
            const dur = formatDuration(runDurationMs(run))
            const rel = formatRelativeTime(run.started_at || run.updated_at)
            const selected = run.id === activeRun.id
            return (
              <button
                key={run.id}
                type="button"
                className={`run-item status-${run.status}`}
                aria-pressed={selected}
                onClick={() => onSelectRun(run.id)}
              >
                <div className="run-item-top">
                  <span className="harness-tag">{run.harness}</span>
                  <span className={`status-pill status-${run.status}`}>
                    <span className={`run-dot ${run.status}`} aria-hidden="true" />
                    {RUN_STATUS_LABELS[run.status] ?? run.status}
                  </span>
                </div>
                <strong className="run-item-title">{run.title}</strong>
                {run.source === 'session' && <span className="session-badge">本机自动捕获</span>}
                <div className="run-item-meta">
                  <span>{run.spans.length} 步</span>
                  {dur && <span>{dur}</span>}
                  {run.total_cost_label && <span>{run.total_cost_label}</span>}
                  {rel && <span className="run-item-time">{rel}</span>}
                </div>
              </button>
            )
          })}
        </div>
      </aside>

      <section className="harness-detail" aria-label="运行白盒时间轴">
        <div className="harness-summary">
          <div className="harness-summary-top">
            <div className="harness-summary-badges">
              <span className="harness-tag">{activeRun.harness}</span>
              <span className={`status-pill status-${activeRun.status}`}>
                <span className={`run-dot ${activeRun.status}`} aria-hidden="true" />
                {RUN_STATUS_LABELS[activeRun.status] ?? activeRun.status}
              </span>
              {activeRun.source === 'session' ? (
                <span className="session-badge">本机自动捕获</span>
              ) : (
                <span className="source-badge">{activeRun.source === 'mcp' ? 'MCP 上报' : 'HTTP 上报'}</span>
              )}
              {formatRelativeTime(activeRun.started_at) && (
                <small>{formatRelativeTime(activeRun.started_at)}</small>
              )}
            </div>
            {canDelete && (
              <div className="harness-delete">
                {confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="btn danger-btn"
                      disabled={deleting}
                      onClick={handleDelete}
                    >
                      {deleting ? '删除中…' : '确认删除'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn quiet-delete"
                    title="删除这条持久化运行记录"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                )}
              </div>
            )}
          </div>

          <h2>{activeRun.title}</h2>
          {activeRun.trigger && <p className="harness-trigger">触发：{activeRun.trigger}</p>}

          <div className="harness-metrics">
            <span>
              <strong>{orderedSpans.length}</strong> 步调用
              {errorCount > 0 && <em className="metric-err">（{errorCount} 步出错）</em>}
            </span>
            {totalDuration && (
              <span>
                <Clock size={14} />
                总耗时 <strong>{totalDuration}</strong>
              </span>
            )}
            {activeRun.total_cost_label && (
              <span>
                <Coins size={14} />
                总成本 <strong>{activeRun.total_cost_label}</strong>
              </span>
            )}
            {linkedCount > 0 && (
              <span>
                <MapPin size={14} />
                已关联 <strong>{linkedCount}</strong> 处流程节点
              </span>
            )}
          </div>

          {activeRun.summary && (
            <div className={`harness-final-summary status-${activeRun.status}`}>{activeRun.summary}</div>
          )}

          {deleteError && (
            <p className="notice danger" role="alert">
              {deleteError}
            </p>
          )}

          <div className="harness-summary-actions">
            <button
              type="button"
              className="primary"
              disabled={!primaryBoardId}
              title={
                primaryBoardId
                  ? '切到流程图并高亮本次运行经过的节点'
                  : '本次运行暂无关联到流程图节点的步骤'
              }
              onClick={() => primaryBoardId && onHighlightRun(activeRun, primaryBoardId)}
            >
              在流程图上高亮路径
              <ArrowRight size={17} />
            </button>
            {!primaryBoardId && (
              <small>上报步骤时传入 board_id/node_id 或 files 即可自动高亮流程图</small>
            )}
          </div>
        </div>

        <div className="glass-timeline-wrap">
          <div className="glass-timeline-head">
            <h3>透明玻璃管运行时间轴</h3>
            <small>按实际执行顺序排列 · 敏感内容已脱敏</small>
          </div>
          {orderedSpans.length === 0 ? (
            <div className="harness-no-spans">
              {activeRun.status === 'running'
                ? '已启动运行，等待步骤上报…'
                : '本次运行未记录具体步骤。'}
            </div>
          ) : (
            <ol className="glass-timeline">
              {orderedSpans.map((span) => (
                <SpanCard
                  key={`${activeRun.id}:${span.id}`}
                  span={span}
                  boards={snapshot.boards}
                  isDemo={snapshot.is_demo}
                  projectRequest={actions.projectRequest}
                  onLocate={(boardId, nodeId) => onHighlightRun(activeRun, boardId, nodeId)}
                />
              ))}
            </ol>
          )}
        </div>
      </section>
    </div>
  )
}
