import { useLayoutEffect, useRef, useState } from 'react'
import { Activity } from 'lucide-react'
import type { BoardActions } from './useBoards'
import { CopyButton } from './CodePreview'
import { SpanFacts, SpanActions } from './SpanFacts'
import { WorkSummary, RunStatus, RunTime } from './WorkSummary'
import { PhaseTrack } from './PhaseTrack'
import { ModuleList } from './ModuleList'
import { presentRun, resolvePhase, sortSpans, type WorkRun, type PhaseChoice } from './runs'
import type { SnapshotPayload } from './pipeline'
import type { Highlight } from './workContext'
import { useHost } from './host'
function HarnessEmpty({ snapshot }: { snapshot: SnapshotPayload }) {
  const agents = snapshot.live_activity?.active_agents ?? []
  const host = useHost()
  const api = window.location.origin
  const query = `?project_id=${encodeURIComponent(snapshot.project_id)}`
  const id = JSON.stringify(snapshot.project_id)
  const httpSnippet = [
    `# 1. 开始一次运行`,
    `RUN_ID=$(curl -sS -X POST "${api}/api/runs${query}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"harness":"My Harness","title":"端到端校验","trigger":"手动触发"}' \\`,
    `  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.run.id)")`,
    ``,
    `# 2. 上报每一步工具调用`,
    `curl -sS -X POST "${api}/api/runs/$RUN_ID/spans${query}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"tool_kind":"http","tool_name":"POST /api/check","title":"校验接口响应","decision_reason":"命中公开入口分支","status":"ok","duration_ms":380}'`,
    ``,
    `# 3. 结束运行`,
    `curl -sS -X POST "${api}/api/runs/$RUN_ID/finish${query}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"status":"ok","summary":"全部检查通过"}'`,
  ].join('\n')

  const mcpSnippet = [
    `# 用 glasspipe setup 配置客户端，或使用 glasspipe mcp（stdio）。HTTP 地址：${api}/mcp${query}`,
    `# 先核对项目：get_cold_start_context(${JSON.stringify({ project_id: snapshot.project_id, project_dir: snapshot.project_dir ?? undefined })})`,
    `1. start_run({ project_id: ${id}, harness: "回归测试", title: "发版前回归", trigger: "手动触发" })`,
    `2. record_span({ project_id: ${id}, run_id, tool_kind: "browser", tool_name: "Playwright.click", title: "打开上传页", decision_reason: "验证主流程入口", status: "ok", duration_ms: 420 })`,
    `3. finish_run({ project_id: ${id}, run_id, status: "ok", summary: "主链路全部通过" })`,
  ].join('\n')

  return (
    <section className="harness-empty" aria-label="工作白盒接入引导">
      <div className="harness-empty-head">
        <span className="harness-empty-icon">
          <Activity size={24} />
        </span>
        <h1>{snapshot.index_state === 'loading' ? '正在读取项目线索…' : '等第一份工作记录'}</h1>
        <p>在项目目录用 Claude Code 或 Codex 开始工作，这里会自动显示工作阶段和涉及的模块。</p>
        {!!agents.length && <p>已检测到 {agents.map((a) => a.agent).join(' / ')}，等待工作开始。</p>}
      </div>
      {host.capabilities.mode === 'ide' ? (
        <p>
          接入自己的自动化流程需要本机服务地址，请{' '}
          <button className="btn" onClick={() => host.openInBrowser?.()}>
            在浏览器打开
          </button>{' '}
          后复制上报示例。
        </p>
      ) : (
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
      )}
    </section>
  )
}

export interface WorkMemory {
  runId?: string
  phases: Map<string, PhaseChoice>
  positions: Map<string, number>
  listTop?: number
  origin?: { key: string; action: string }
  details?: string
  all?: string
}
interface Props {
  runs: WorkRun[]
  snapshot: SnapshotPayload
  actions: BoardActions
  work: WorkMemory
  highlight: Highlight
}
export function HarnessView({ runs, snapshot, actions, work, highlight }: Props) {
  const [id, select] = useState(work.runId ?? runs[0]?.id)
  const run = runs.find((r) => r.id === id) ?? runs[0]
  const [removed, notify] = useState(false)
  useLayoutEffect(() => {
    if (id && id !== run?.id) {
      notify(true)
      work.phases.delete(id)
      work.positions.delete(id)
      select(run?.id)
    }
    work.runId = run?.id
  }, [run?.id, id, work])
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = work.listTop ?? 0
  }, [work])
  if (!run) return <HarnessEmpty snapshot={snapshot} />
  return (
    <div className="harness">
      <aside className="harness-list">
        <h2>
          工作记录 <small>{runs.length}</small>
        </h2>
        <div
          ref={list}
          onScroll={(e) => {
            work.listTop = e.currentTarget.scrollTop
          }}
        >
          {runs.map((r) => (
            <button
              key={r.id}
              aria-pressed={r === run}
              onClick={() => {
                work.runId = r.id
                notify(false)
                select(r.id)
              }}
            >
              <span className="row">
                <strong>{r.harness}</strong>
                <RunStatus run={r} actions={actions} />
              </span>
              <span>{presentRun(r).label}</span>
              <RunTime run={r} relative />
            </button>
          ))}
        </div>
      </aside>
      <Detail key={run.id} {...{ run, snapshot, actions, work, highlight }} missing={removed} />
    </div>
  )
}
function Detail({
  run,
  snapshot,
  actions,
  work,
  highlight,
  missing,
}: Omit<Props, 'runs'> & { run: WorkRun; missing: boolean }) {
  const [choice, select] = useState(work.phases.get(run.id))
  const chosen = resolvePhase(run, choice),
    phase = chosen ?? resolvePhase(run)
  const [adjusted, warn] = useState(false)
  useLayoutEffect(() => {
    if (choice && !chosen) {
      work.phases.delete(run.id)
      select(undefined)
      warn(true)
    }
  }, [run.id, choice, chosen, work])
  const root = useRef<HTMLElement>(null)
  const [details, expand] = useState(work.details === run.id)
  const [all, show] = useState(work.all === run.id)
  useLayoutEffect(() => {
    const el = root.current!
    el.scrollTop = work.positions.get(run.id) ?? 0
    if (work.origin) {
      const origin = work.origin
      const target = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-action]')).find(
        (b) =>
          b.closest<HTMLElement>('[data-module]')?.dataset.module === origin.key &&
          b.dataset.action === origin.action,
      )
      target?.focus({ preventScroll: true })
      work.origin = undefined
    }
  }, [run.id, work])
  const spans = sortSpans(run.spans).filter((s) => !phase || phase.span_ids.includes(s.id))
  const empty = !phase?.modules.length
  const modules = { snapshot, run, highlight, online: actions.connection === 'connected' }
  return (
    <section
      ref={root}
      className="harness-detail"
      aria-label="工作概览"
      onScroll={(e) => work.positions.set(run.id, e.currentTarget.scrollTop)}
      onClickCapture={(e) => {
        const button = (e.target as Element).closest('button'),
          module = button?.closest<HTMLElement>('[data-module]')
        if (module?.dataset.module && button?.dataset.action)
          work.origin = { key: module.dataset.module, action: button.dataset.action }
      }}
    >
      {(missing || adjusted) && (
        <p role="status">{missing ? '工作记录已移除，显示最近工作。' : '阶段已调整，已返回当前阶段。'}</p>
      )}
      <WorkSummary {...modules} actions={actions} />
      {phase ? (
        <PhaseTrack
          {...{ run, phase }}
          choose={(p) => {
            warn(false)
            select(p)
            work.phases.set(run.id, { id: p.id, span_ids: p.span_ids })
            work.details = work.all = undefined
            expand(false)
            show(false)
          }}
        />
      ) : (
        <p>{run.status === 'running' ? '等待第一个阶段…' : '未记录工作阶段'}</p>
      )}
      {!empty && <ModuleList {...modules} phase={phase} />}
      {run.touched_modules.length > (phase?.modules.length ?? 0) && (
        <details
          className="all-modules"
          open={all}
          onToggle={(e) => {
            show(e.currentTarget.open)
            work.all = e.currentTarget.open ? run.id : undefined
          }}
        >
          <summary>查看本次全部 {run.touched_modules.length} 个模块</summary>
          {all && <ModuleList {...modules} />}
        </details>
      )}
      <details
        className="work-details"
        open={details}
        onToggle={(e) => {
          expand(e.currentTarget.open)
          work.details = e.currentTarget.open ? run.id : undefined
        }}
      >
        <summary>
          {empty ? '未关联地图模块 · ' : ''}查看 {spans.length} 条执行明细
        </summary>
        {details &&
          spans.map((span) => (
            <SpanFacts
              key={span.id}
              span={span}
              actions={
                <SpanActions
                  {...{ span, snapshot, actions }}
                  locate={() => highlight(run, span.board_id!, span.node_id!, false, phase)}
                />
              }
            />
          ))}
      </details>
    </section>
  )
}
