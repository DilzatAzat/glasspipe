import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  CodeXml,
  Coins,
  Copy,
  Crosshair,
  FileDiff,
  GitBranch,
  PencilRuler,
  X,
  Zap,
} from 'lucide-react'
import type {
  AiRequest,
  FileDiffResponse,
  MacroPhase,
  PipelineBoard,
  PipelineNode,
  RunSpan,
  SearchHit,
  SnapshotPayload,
  TraceStep,
} from './pipeline'
import type { BoardActions } from './useBoards'
import { errorIndex, location, previewKey, targetFor, targets, type Evidence, type Target } from './anchors'
import { latestEdit } from './hierarchy'
import { planned, title } from './model'
import { CodePreview } from './CodePreview'
import {
  SPAN_STATUS_LABELS,
  TOOL_KIND_LABELS,
  formatDuration,
  focusPhase,
  phaseStatus,
  type WorkRun,
  sortSpans,
} from './runs'

type Read = BoardActions['projectRequest']
function validCommit(value?: string | null) {
  return value && /^[0-9a-f]{4,64}$/i.test(value) ? value : undefined
}

// Diff selection is independent of the source location used for a new instruction.
function DiffFiles({ paths, base, read }: { paths: string[]; base?: string; read: Read }) {
  const [selected, select] = useState('')
  const path = paths.includes(selected) ? selected : paths[0]
  return (
    <>
      {paths.length > 1 && (
        <select aria-label="选择改动文件" value={path} onChange={(e) => select(e.target.value)}>
          {paths.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      )}
      <Diff key={path} path={path} base={base} read={read} />
    </>
  )
}

function Diff({ path, base, read }: { path: string; base?: string | null; read: Read }) {
  const [diff, setDiff] = useState<FileDiffResponse>(),
    [error, fail] = useState('')
  useEffect(() => {
    const abort = new AbortController(),
      q = new URLSearchParams({ path })
    if (base) q.set('base', base)
    read<FileDiffResponse>(`/api/diff?${q}`, { signal: abort.signal })
      .then((d) => {
        if (!abort.signal.aborted) setDiff(d)
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message)
      })
    return () => abort.abort()
  }, [path, base, read])
  if (!diff) return <p>{error || '正在读取改动…'}</p>
  if (!diff.has_changes) return <p>当前文件没有可显示的差异。</p>
  return (
    <div className="diff">
      <small>
        对比 {diff.base_commit?.slice(0, 8) || 'HEAD'}　+{diff.stats.additions}　−{diff.stats.deletions}
      </small>
      <pre tabIndex={0}>
        {diff.diff.split('\n').map((line, i) => (
          <span
            key={i}
            className={
              line.startsWith('+')
                ? 'add'
                : line.startsWith('-')
                  ? 'del'
                  : line.startsWith('@@')
                    ? 'hunk'
                    : ''
            }
          >
            {line}
            {'\n'}
          </span>
        ))}
      </pre>
      {diff.truncated && <small>仅显示部分差异</small>}
    </div>
  )
}
function Status({
  r,
  save,
  disabled,
}: {
  r: AiRequest
  save: (state: 'open' | 'done', instruction?: string) => Promise<void>
  disabled: boolean
}) {
  const [extra, write] = useState('')
  return (
    <div className="request">
      <small>
        {r.id} · {r.scope_label}
      </small>
      <strong>
        <Zap size={15} />
        {r.state === 'open'
          ? '已标记 · 等待 AI 领取'
          : r.state === 'claimed'
            ? `${r.claimed_by || 'AI'} 已领取`
            : r.state === 'review'
              ? `AI 已回报：${r.result_summary || '等待确认'}`
              : '已确认通过'}
      </strong>
      <details>
        <summary>{r.state === 'review' ? '查看要求 / 补充意见' : '查看要求'}</summary>
        <p>{r.target_message}</p>
        {r.instruction}
        {r.state === 'review' && !disabled && (
          <input placeholder="退回时补充要求（选填）" value={extra} onChange={(e) => write(e.target.value)} />
        )}
      </details>
      {r.state === 'review' && !disabled && (
        <div className="row">
          <button className="btn" onClick={() => save('done')}>
            确认通过
          </button>
          <button
            className="btn"
            onClick={() => save('open', extra.trim() ? `${r.instruction}\n补充：${extra.trim()}` : undefined)}
          >
            还要再改
          </button>
        </div>
      )}
    </div>
  )
}
interface Props {
  board: PipelineBoard
  node: PipelineNode
  hit?: SearchHit
  snapshot: SnapshotPayload
  actions: BoardActions
  close: () => void
  drafts: Map<string, string>
  overlayRun?: WorkRun
  runs: WorkRun[]
  phaseId?: string
  intervene?: boolean
  onOpenRun?: (runId: string) => void
}
export function NodeInspector(props: Props) {
  const { board, node, hit, snapshot, close } = props
  const cases = node.error_cases ?? []
  const isPlan = planned(snapshot, board, node)
  const initial = errorIndex(node, hit)
  const drawer = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!props.intervene || snapshot.is_demo) return
    const field = drawer.current?.querySelector<HTMLTextAreaElement>('.intent textarea')
    if (!field) return
    field.focus({ preventScroll: true })
    field
      .closest('.intent')
      ?.scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
  }, [props.intervene, snapshot.is_demo])
  const [index, select] = useState<number | null | undefined>(
    props.intervene || hit?.matched_field === 'request'
      ? null
      : initial >= 0
        ? initial
        : cases.length === 1
          ? 0
          : cases.length
            ? undefined
            : null,
  )
  const single = index != null ? cases[index] : undefined
  return (
    <aside ref={drawer} className="drawer" aria-label="步骤详情">
      <button className="close" aria-label="关闭详情" onClick={close}>
        <X size={19} />
      </button>
      {isPlan ? (
        <h4>
          <PencilRuler size={18} />
          规划中
        </h4>
      ) : cases.length || node.kind === 'error' ? (
        <h4 className="danger">
          <CircleAlert size={18} />
          {single?.code || (cases.length ? `${cases.length} 条提示` : '提示')} · 用户会看到
        </h4>
      ) : (
        <h4>
          <CircleCheck size={18} /> {title(node)}
        </h4>
      )}
      {cases.length > 1 && (
        <div className="choices">
          {cases.map((c, i) => (
            <button key={i} aria-pressed={i === index} title={c.condition} onClick={() => select(i)}>
              {i + 1}. {c.code} {c.message}
            </button>
          ))}
          <button aria-pressed={index === null} onClick={() => select(null)}>
            全部 {cases.length} 条
          </button>
        </div>
      )}
      {single ? (
        <>
          <h3 className="quote">{single.message}</h3>
          <p className="condition">
            {single.condition || node.trigger}
            {single.suggestion && ` · ${single.suggestion}`}
          </p>
        </>
      ) : (
        <div className="description">
          <h3>{isPlan ? node.title : node.outcome || node.spec?.responsibility || node.title}</h3>
          <p>
            {[
              node.trigger,
              isPlan ? node.outcome : null,
              node.spec?.responsibility !== node.outcome && node.spec?.responsibility,
              node.detail?.summary,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      )}
      {isPlan && <p className="blueprint">规划蓝图节点 · 尚未写代码，可直接让 AI 按此实现</p>}
      <Work key={`${index}:${!!isPlan}`} {...props} index={index} change={select} plan={!!isPlan} />
    </aside>
  )
}

function RuntimeSpanItem({ span }: { span: RunSpan }) {
  const [ioOpen, setIoOpen] = useState(span.status === 'error')
  const hasIo = !!(span.input_summary || span.output_summary)
  const duration = formatDuration(span.duration_ms)
  const kindLabel = TOOL_KIND_LABELS[span.tool_kind] ?? TOOL_KIND_LABELS.other
  const statusLabel = SPAN_STATUS_LABELS[span.status] ?? span.status
  return (
    <li className={`runtime-card status-${span.status}`}>
      <div className="runtime-card-head">
        <span className={`runtime-seq status-${span.status}`}>#{span.seq}</span>
        <span className={`tool-pill tool-${span.tool_kind}`}>{kindLabel}</span>
        <code className="tool-name" title={span.tool_name}>
          {span.tool_name}
        </code>
        <span className={`status-pill status-${span.status}`}>{statusLabel}</span>
      </div>
      <strong className="runtime-card-title">{span.title}</strong>
      {(duration || span.cost_label || span.stage) && (
        <div className="runtime-card-meta">
          {span.stage && <span>{span.stage}</span>}
          {duration && (
            <span>
              <Clock size={12} />
              {duration}
            </span>
          )}
          {span.cost_label && (
            <span>
              <Coins size={12} />
              {span.cost_label}
            </span>
          )}
        </div>
      )}
      {span.decision_reason && (
        <div className="span-decision compact">
          <GitBranch size={13} aria-hidden="true" />
          <span>
            <strong>分支判断：</strong>
            {span.decision_reason}
          </span>
        </div>
      )}
      {hasIo && (
        <div className="span-io compact">
          <button
            type="button"
            className="span-io-toggle"
            aria-expanded={ioOpen}
            onClick={() => setIoOpen((open) => !open)}
          >
            {ioOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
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
    </li>
  )
}

function RuntimeSection({
  run,
  phase,
  spans,
  onOpenRun,
}: {
  run: WorkRun
  phase?: MacroPhase
  spans: RunSpan[]
  onOpenRun?: (runId: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <section className="runtime-section" aria-label="模块工作记录">
      <div className="runtime-head">
        <h3>{run.status === 'running' ? '当前涉及工作' : '最近工作记录'}</h3>
        {onOpenRun && (
          <button className="runtime-jump" onClick={() => onOpenRun(run.id)}>
            工作白盒 <ArrowRight size={13} />
          </button>
        )}
      </div>
      <p>
        {run.harness} · {phase ? `${phase.title} · ${phaseStatus[phase.status]}` : run.macro_summary}
      </p>
      {!!spans.length && (
        <details className="work-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>查看底层执行明细（{spans.length} 条）</summary>
          {open && (
            <ul>
              {spans.map((span) => (
                <RuntimeSpanItem key={span.id} span={span} />
              ))}
            </ul>
          )}
        </details>
      )}
    </section>
  )
}

function TraceTimeline({
  steps,
  links,
  selected,
  open,
}: {
  steps: TraceStep[]
  links: Map<string, Target>
  selected?: string
  open: (id: string) => void
}) {
  return (
    <section className="trace" aria-label="黑盒透视">
      <h3>黑盒透视 · 幕后经过这几步</h3>
      <ol>
        {steps.map(({ stage, title, detail, anchor_id: id }, i) => {
          const target = id && links.get(id)
          return (
            <li key={i}>
              <span className="trace-number" aria-hidden="true">
                {i + 1}
              </span>
              <span className="trace-stage">{stage}</span>
              <strong>{title}</strong>
              {detail && <p>{detail}</p>}
              {target && id && (
                <button title={target.path} aria-pressed={selected === id} onClick={() => open(id)}>
                  <CodeXml size={14} />
                  看代码 <code>{location(target.path.split('/').pop()!, target.focus_line)}</code>
                </button>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Work({
  board,
  node,
  snapshot: s,
  actions,
  hit,
  index,
  change,
  plan,
  drafts,
  overlayRun,
  runs,
  phaseId,
  intervene,
  onOpenRun,
}: Props & { index?: number | null; change: (i: number | null) => void; plan: boolean }) {
  const key = `${board.board_id}:${node.id}`,
    fresh = s.node_freshness[key],
    activity = s.live_activity?.node_matches?.[key]
  const cases = node.error_cases ?? [],
    single = index != null ? cases[index] : undefined
  const scope = single
    ? `只改这条 ${single.code || ''} 提示`
    : cases.length > 1 && index === null
      ? `全部 ${cases.length} 条提示`
      : plan
        ? '实现该规划模块'
        : '整个步骤'
  const draftKey = JSON.stringify([key, index, single?.message, plan])
  const [text, write] = useState(drafts.get(draftKey) || ''),
    [busy, pending] = useState(false),
    [notice, tell] = useState('')
  const [panel, show] = useState(''),
    [line, jump] = useState<number>(),
    [evidence, record] = useState<Evidence>(),
    [selected, pick] = useState<number>()
  const files = plan || s.is_demo ? [] : targets(node, fresh)
  // An explicit trace click follows that step's own symbol/text, even while the
  // instruction and its copied evidence stay scoped to one error message.
  const [trace, setTrace] = useState<{ id: string; serial: number }>()
  const [traceLine, setTraceLine] = useState<number>()
  const links = new Map<string, Target>()
  if (!s.is_demo && node.trace?.length)
    for (const a of node.anchors ?? []) {
      if (!a.id) continue
      const resolved = fresh?.resolved_anchors?.find((r) => r.anchor_id === a.id && r.path === a.path)
      links.set(a.id, { ...a, ...resolved, anchor_id: a.id })
    }
  const step = panel === 'trace' && trace ? links.get(trace.id) : undefined
  const original = targetFor(
    files,
    single,
    hit?.kind !== 'error_case' || index === errorIndex(node, hit) ? hit?.anchor : undefined,
  )
  const file = selected == null || !files[selected] ? original : targetFor([files[selected]], single)
  const sourceLine = (f: Target) => {
    if (evidence?.key === previewKey(f, line)) return evidence.line
    if (!single) return f.focus_line
    return files.find((a) => a.path === f.path && a.text === single.message && !a.symbol)?.focus_line
  }
  const all = s.requests.filter((r) => r.node_id === node.id && r.board_id === board.board_id)
  // Other error cases may have different owners and review outcomes. Never approve
  // a sibling's request while viewing a single error message.
  const scoped = all.filter((r) => {
    if (index === null) return true
    if (!r.target_message) return r.error_case_index == null || r.error_case_index === index
    const matches = cases.filter((c) => c.message === r.target_message)
    if (!matches.length) return false
    return !single || (matches.length === 1 && r.target_message === single.message)
  })
  const active = scoped
    .filter((r) => r.state !== 'done')
    .sort((a, b) => Number(b.state === 'review') - Number(a.state === 'review'))
  const items = active.length ? active : scoped.slice(0, 1)
  const event = latestEdit(activity?.live_events)
  const shared = file?.shared_nodes?.length || 0
  const [requestId, selectRequest] = useState(hit?.request_id)
  const request =
    active.find((r) => r.id === requestId) ?? active.find((r) => validCommit(r.base_commit)) ?? active[0]
  const requestBase = validCommit(request?.base_commit)
  const base = requestBase ?? validCommit(fresh?.baseline_commit) ?? validCommit(board.synced_at_commit)
  const reported = request?.files_changed ?? []
  const paths = [
    ...new Set([
      ...reported,
      ...(file ? [file.path] : []),
      ...files.map((a) => a.path),
      ...(request?.anchors ?? []).map((a) => a.path),
    ]),
  ].filter((path) => path && !files.some((a) => a.path === path && a.kind === 'directory'))
  const changed =
    active.some((r) => r.state === 'review' || validCommit(r.base_commit) || r.files_changed?.length) ||
    fresh?.state === 'stale' ||
    activity?.dirty_files?.length ||
    s.live_activity?.dirty_files?.includes(file?.path || '')
  const canDiff = !s.is_demo && !!changed && paths.length > 0
  const canSend = index !== undefined && !!text.trim() && !busy
  const matchesModule = (m: { board_id: string; node_id: string }) =>
    m.board_id === board.board_id && m.node_id === node.id
  const runtimeRun = (overlayRun ? [overlayRun] : runs).find((run) => run.touched_modules.some(matchesModule))
  const phases = runtimeRun?.phases.filter((p) => p.modules.some(matchesModule)) ?? []
  const currentPhase = phases.find((p) => p.id === phaseId) ?? focusPhase(phases)
  const runtimeSpans = runtimeRun
    ? sortSpans(runtimeRun.spans).filter((sp) => sp.board_id === board.board_id && sp.node_id === node.id)
    : []
  function update(value: string) {
    write(value)
    drafts.set(draftKey, value)
    tell('')
  }
  async function run(task: () => Promise<string>) {
    pending(true)
    tell('')
    try {
      tell(await task())
    } catch (e) {
      tell(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      pending(false)
    }
  }
  function mark() {
    return run(async () => {
      const r = await actions.saveRequest({
        board_id: board.board_id,
        node_id: node.id,
        error_case_index: index ?? null,
        target_message: single?.message ?? null,
        scope_label: scope,
        instruction: text.trim(),
      })
      update('')
      return `${r.id} · 对 AI 说「处理我在地图标的 ${r.id}」`
    })
  }
  function copy() {
    return run(async () => {
      const instruction = [
        `${s.project_name} › ${board.title} › ${node.title}`,
        scope,
        single
          ? `原文：${single.message}；条件：${single.condition}。不要改变其他分支。`
          : cases.map((c) => c.message).join('\n'),
        plan
          ? `蓝图：${node.trigger || ''} → ${node.outcome || node.spec?.responsibility || ''}`
          : file
            ? `参考：${location(file.path, sourceLine(file))}`
            : '',
        evidence?.notFound ? '未找到原文，请先查明位置，不要猜测。' : '',
        text.trim(),
        '请验证并说明影响范围。',
      ]
        .filter(Boolean)
        .join('\n')
      await navigator.clipboard.writeText(instruction)
      return '已复制，请粘贴到 AI 对话'
    })
  }
  return (
    <>
      {runtimeRun && (
        <RuntimeSection
          run={runtimeRun}
          spans={runtimeSpans}
          key={runtimeRun.id}
          phase={currentPhase}
          onOpenRun={onOpenRun}
        />
      )}
      {!!node.trace?.length && (
        <TraceTimeline
          steps={node.trace}
          links={links}
          selected={step?.anchor_id}
          open={(id) => {
            setTrace((prev) => ({ id, serial: (prev?.serial ?? 0) + 1 }))
            setTraceLine(undefined)
            show('trace')
          }}
        />
      )}
      {(file || canDiff || step) && (
        <section className="source">
          <div className="file-row">
            <CodeXml size={17} />
            <code title={step?.path ?? file?.path ?? paths[0]}>
              {step
                ? location(step.path.split('/').pop()!, traceLine ?? step.focus_line)
                : file
                  ? location(file.path.split('/').pop()!, sourceLine(file))
                  : paths[0]}
            </code>
            {step ? (
              <button aria-expanded="true" onClick={() => show('')}>
                收起代码
              </button>
            ) : (
              file && (
                <button aria-expanded={panel === 'code'} onClick={() => show(panel === 'code' ? '' : 'code')}>
                  看原文 <ChevronRight size={14} />
                </button>
              )
            )}
            {canDiff && (
              <button aria-expanded={panel === 'diff'} onClick={() => show(panel === 'diff' ? '' : 'diff')}>
                <FileDiff size={14} />
                看改动 diff
              </button>
            )}
          </div>
          {step && (
            <CodePreview
              key={JSON.stringify([trace?.serial, previewKey(step, traceLine)])}
              projectRequest={actions.projectRequest}
              target={step}
              explicitLine={traceLine ?? step.focus_line}
              onLine={setTraceLine}
              reveal
            />
          )}
          {panel === 'code' && file && files.length > 1 && (
            <select
              aria-label="选择关联源码"
              value={
                selected ?? files.findIndex((a) => a.path === file.path && a.anchor_id === file.anchor_id)
              }
              onChange={(e) => {
                pick(+e.target.value)
                jump(undefined)
                record(undefined)
              }}
            >
              {files.map((a, i) => (
                <option key={i} value={i}>
                  {a.path} {a.symbol || a.text}
                </option>
              ))}
            </select>
          )}
          {panel === 'code' && file && (
            <CodePreview
              key={previewKey(file, line)}
              projectRequest={actions.projectRequest}
              target={file}
              explicitLine={line}
              onLine={jump}
              errorCase={!!single}
              onEvidence={record}
            />
          )}
          {panel === 'diff' && canDiff && (
            <>
              {active.length > 1 && (
                <select
                  aria-label="选择对比待办"
                  value={request.id}
                  onChange={(e) => selectRequest(e.target.value)}
                >
                  {active.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id} · {r.instruction}
                    </option>
                  ))}
                </select>
              )}
              <DiffFiles
                key={`${request?.id}:${base}:${s.head_commit}:${request?.revision ?? request?.updated_at}`}
                paths={paths}
                base={base}
                read={actions.projectRequest}
              />
            </>
          )}
          {fresh?.state === 'missing' && <small>源码可能已移动，请先确认文件和原文。</small>}
        </section>
      )}
      {event && !runtimeRun && (
        <div className="recent">
          <Activity size={20} />
          <div>
            {event.agent} 近期编辑了关联文件
            <small>{shared >= 1 ? `另有 ${shared} 个节点共用此位置，` : ''}未确认具体改动行</small>
          </div>
        </div>
      )}
      {items.length > 0 && (
        <div className="requests">
          {items.map((r) => (
            <Status
              key={`${r.id}:${r.state}`}
              r={r}
              disabled={busy || s.is_demo}
              save={(state, instruction) =>
                run(async () => {
                  await actions.saveRequest({ state, instruction }, r)
                  return state === 'done' ? '已确认通过' : '已重新标记，等待 AI 领取'
                })
              }
            />
          ))}
        </div>
      )}
      {s.is_demo ? (
        <p className="demo">当前为内置示例（只读），切到你的本地项目即可标修改或梳框架</p>
      ) : (
        <div className="intent" data-intervene={intervene}>
          <h2>{plan ? '让 AI 实现这里' : '想改哪里？'}</h2>
          <label className="scope">
            <Crosshair size={18} />
            {cases.length ? (
              <select
                aria-label="修改范围"
                value={index === undefined ? '' : index === null ? 'all' : index}
                onChange={(e) => change(e.target.value === 'all' ? null : +e.target.value)}
              >
                <option disabled value="">
                  请先选择上方一条提示或全部
                </option>
                {cases.map((c, i) => (
                  <option key={i} value={i}>
                    {i === index ? scope : `${i + 1}. ${c.message}`}
                  </option>
                ))}
                <option value="all">{cases.length === 1 ? '整个步骤' : `全部 ${cases.length} 条提示`}</option>
              </select>
            ) : (
              scope
            )}
          </label>
          {intervene && <p className="intervene-hint">可直接在此告诉 AI 调整方向或暂停该模块改动</p>}
          <textarea
            maxLength={4000}
            aria-label="修改要求"
            value={text}
            placeholder={plan ? '说明要实现的行为和验收条件…' : '例如：请暂停这里的改动，先说明影响范围。'}
            onChange={(e) => update(e.target.value)}
          />
          <div className="buttons">
            <button className="primary" disabled={!canSend} onClick={s.mcp_connected ? mark : copy}>
              {s.mcp_connected ? <Zap /> : <Copy />}
              {s.mcp_connected ? '标记给 AI' : '复制修改要求给 AI'}
            </button>
            <button className="btn" disabled={!canSend} onClick={s.mcp_connected ? copy : mark}>
              {s.mcp_connected ? '复制要求' : '加入待办标记'}
            </button>
          </div>
          <small role="status">
            {notice ||
              (s.mcp_connected
                ? '标记后，对 AI 说「处理我在地图标的那处」'
                : '复制后粘贴到 AI 对话，不会自动执行。')}
          </small>
        </div>
      )}
    </>
  )
}
