import { useLayoutEffect, useRef, useState } from 'react'
import { MessageSquareShare, X } from 'lucide-react'
import type {
  AiRequest,
  MacroPhase,
  PipelineBoard,
  PipelineNode,
  SearchHit,
  SnapshotPayload,
} from './pipeline'
import type { BoardActions } from './useBoards'
import { errorIndex, previewKey, targetFor, targets, type Evidence } from './anchors'
import { latestEdit } from './hierarchy'
import { DRIFT_LABELS, drift, planned, SYNC_PROMPT, title } from './model'
import { focusPhase, sortSpans, type WorkRun, phaseStatus, RUN_STATUS_LABELS } from './runs'
import { SpanFacts } from './SpanFacts'
import { SourcePanel } from './SourcePanel'
import { projectPrompt } from './projectPrompt'
import { IntentComposer } from './IntentComposer'
import { DiffFiles, validCommit, RequestReview, ReviewActions } from './RequestReview'
import { Button } from './ui'
import { useApiOrigin } from './host'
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
  phase?: MacroPhase
  intervene?: boolean
  onOpenRun?: (runId: string) => void
}
function Runtime({ board, node, runs, overlayRun, phase, onOpenRun, actions }: Props) {
  const matches = (m: { board_id?: string | null; node_id?: string | null }) =>
    m.board_id === board.board_id && m.node_id === node.id
  const run = (overlayRun ? [overlayRun] : runs).find((r) => r.touched_modules.some(matches))
  const [expanded, expand] = useState(false)
  if (!run) return null
  const current = phase ?? focusPhase(run.phases.filter((p) => p.modules.some(matches)))
  const scoped = sortSpans(run.spans).filter((s) => !current || current.span_ids.includes(s.id))
  const direct = scoped.filter(matches)
  const spans = direct.length ? direct : current ? scoped : []
  const status =
    actions.connection !== 'connected' && run.status === 'running'
      ? '断开前进行中'
      : run.status !== 'running'
        ? current?.status === 'retry'
          ? '曾重试'
          : current?.status === 'skipped'
            ? '已跳过'
            : current?.status === 'error'
              ? '阶段出错'
              : RUN_STATUS_LABELS[run.status]
        : current
          ? phaseStatus[current.status]
          : '进行中'
  return (
    <section className="runtime">
      <div className="row wrap">
        <small>{[run.harness, current?.title, status].filter(Boolean).join(' · ')}</small>
        {!overlayRun && <button onClick={() => onOpenRun?.(run.id)}>查看工作</button>}
      </div>
      {spans.length > 0 && (
        <details onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>
            {direct.length ? '模块调用' : '查看阶段明细（非模块专属）'} · {spans.length} 条
          </summary>
          {expanded && spans.map((span) => <SpanFacts key={span.id} span={span} compact />)}
        </details>
      )}
    </section>
  )
}
function Description({ text }: { text: string }) {
  return text.length > 110 ? (
    <details>
      <summary>{text.slice(0, 60)}… 展开全文</summary>
      <p>{text}</p>
    </details>
  ) : (
    <p>{text}</p>
  )
}
type Pin = Pick<AiRequest, 'id' | 'revision'>
/** Text sent back into the host chat: the step, the chosen error and any open request. */
export function chatMessage(
  s: SnapshotPayload,
  board: PipelineBoard,
  node: PipelineNode,
  single?: { code?: string | null; message: string },
  request?: AiRequest,
) {
  return [
    `请看 Glasspipe 项目「${s.project_name}」里的「${board.title} › ${title(node)}」（board_id: ${board.board_id}，node_id: ${node.id}）。`,
    single && `报错：${single.code ? `${single.code} ` : ''}${single.message}`,
    request && `待办 ${request.id}（${request.scope_label}）：${request.instruction}`,
    projectPrompt(s),
  ]
    .filter(Boolean)
    .join('\n')
}
function SendToChat({ text, send }: { text: string; send: (text: string) => Promise<void> }) {
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  return (
    <>
      <Button
        intent="quiet"
        disabled={status === 'sending'}
        onClick={() => {
          setStatus('sending')
          send(text).then(
            () => setStatus('sent'),
            () => setStatus('failed'),
          )
        }}
      >
        <MessageSquareShare />
        发回对话
      </Button>
      {status === 'sent' && <small role="status">已发回对话</small>}
      {status === 'failed' && <small role="status">对话没有接收，请重试。</small>}
    </>
  )
}
export function NodeInspector(props: Props) {
  const { board, node, hit, snapshot: s, actions, close, drafts } = props
  const host = actions.transport.capabilities
  const intervene = props.intervene && !host.readonly
  // Host's verified loopback origin in the IDE; page origin in the browser.
  const api = useApiOrigin(actions.transport)
  const cases = node.error_cases ?? [],
    initial = errorIndex(node, hit)
  const [index, select] = useState<number | null>(
    initial >= 0 ? initial : cases.length === 1 && !intervene && !hit?.request_id ? 0 : null,
  )
  const [pin, setPin] = useState<Pin | undefined>(
    hit?.request_id ? { id: hit.request_id, revision: hit.request_revision! } : undefined,
  )
  const [review, showReview] = useState(!!pin)
  const [compose, edit] = useState(!!intervene)
  const [evidence, record] = useState<Evidence>()
  const priorScroll = useRef(0)
  const body = useRef<HTMLDivElement>(null)
  const key = `${board.board_id}:${node.id}`,
    fresh = s.node_freshness[key],
    activity = s.live_activity?.node_matches?.[key]
  const drifted = drift(s, board, node)
  const plan = !!planned(s, board, node),
    single = index === null ? undefined : cases[index]
  const scope = single
    ? `只改这条 ${single.code || ''} 提示`
    : cases.length > 1
      ? `全部 ${cases.length} 条提示`
      : plan
        ? '实现该规划模块'
        : '整个步骤'
  const files = plan || s.is_demo ? [] : targets(node, fresh)
  const original = targetFor(
    files,
    single,
    hit?.matched_field === 'trace' || (hit?.kind === 'error_case' && index !== initial)
      ? undefined
      : hit?.anchor,
  )
  const requests = s.requests.filter((r) => r.board_id === board.board_id && r.node_id === node.id)
  const scoped = requests.filter(
    (r) =>
      index === null ||
      (r.target_message
        ? r.target_message === single?.message &&
          cases.filter((c) => c.message === r.target_message).length === 1
        : r.error_case_index === index || r.error_case_index == null),
  )
  const reviews = scoped.filter((r) => r.state === 'review')
  // Pin both identity and version. Never replace a vanished review with a sibling.
  const current = pin && requests.find((r) => r.id === pin.id)
  const stale = !!pin && (!current || current.revision !== pin.revision)
  const request = pin
    ? stale
      ? undefined
      : current
    : review
      ? undefined
      : (reviews[0] ?? scoped.find((r) => r.state !== 'done'))
  const base =
    validCommit(request?.base_commit) ??
    validCommit(fresh?.baseline_commit) ??
    validCommit(board.synced_at_commit)
  const paths = [
    ...new Set([
      ...(request?.files_changed?.length
        ? request.files_changed
        : [...(request?.anchors ?? []).map((a) => a.path), ...files.map((a) => a.path)]),
    ]),
  ].filter((p) => p && !files.some((a) => a.path === p && a.kind === 'directory'))
  const changed =
    request?.state === 'review' ||
    request?.base_commit ||
    request?.files_changed?.length ||
    fresh?.state === 'stale' ||
    activity?.dirty_files?.length ||
    paths.some((p) => s.live_activity?.dirty_files.includes(p))
  const event = latestEdit(activity?.live_events)
  const result = single?.message || node.outcome || node.spec?.responsibility
  const description = [
    ...new Set(
      single
        ? [single.condition || node.trigger, single.suggestion]
        : [node.trigger, node.spec?.responsibility, node.detail?.summary],
    ),
  ]
    .filter((t) => t && t !== result && t !== node.title)
    .join(' · ')
  useLayoutEffect(() => {
    body.current!.scrollTop = review ? 0 : priorScroll.current
  }, [review, pin])
  function inspect(r?: AiRequest) {
    if (!review) priorScroll.current = body.current!.scrollTop
    setPin(r && { id: r.id, revision: r.revision })
    showReview(true)
  }
  return (
    <aside className="drawer" aria-label="步骤详情">
      <div className="drawer-head">
        <div className="row">
          <h2>{title(node)}</h2>
          <button autoFocus={!intervene} className="close" aria-label="关闭详情" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {cases.length > 0 && !review ? (
          <select
            aria-label="修改范围"
            value={index ?? 'all'}
            onChange={(e) => {
              select(e.target.value === 'all' ? null : +e.target.value)
              setPin(undefined)
              record(undefined)
            }}
          >
            {cases.map((c, i) => (
              <option value={i} key={i}>
                {cases.length === 1 ? '只改这条提示' : `${i + 1}. ${c.code || ''} ${c.message}`}
              </option>
            ))}
            <option value="all">{cases.length > 1 ? `全部 ${cases.length} 条提示` : '整个步骤'}</option>
          </select>
        ) : (
          !review && <small>{scope}</small>
        )}
      </div>
      <div className="drawer-body" ref={body}>
        {/* Shared by the normal and review states: a reviewer needs to know the code moved too. */}
        {drifted && (
          <p className="drift-reason" role="status" data-drift={drifted.state}>
            <strong>{DRIFT_LABELS[drifted.state]}</strong>
            {drifted.reason && <span>{drifted.reason}</span>}
            <small>在 AI 对话里说「{SYNC_PROMPT}」即可更新这一步。</small>
          </p>
        )}
        {review && (
          <section className="review">
            <div className="row">
              <button
                autoFocus={!hit?.request_id}
                onClick={() => {
                  showReview(false)
                  setPin(undefined)
                }}
              >
                ← 返回详情
              </button>
              <h3>审改动</h3>
            </div>
            {scoped.length > 1 && (
              <select
                aria-label="选择对比待办"
                value={stale ? '' : (pin?.id ?? '')}
                onChange={(e) => inspect(scoped.find((r) => r.id === e.target.value))}
              >
                <option value="" disabled>
                  选择待办
                </option>
                {scoped.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} · {r.instruction}
                  </option>
                ))}
              </select>
            )}
            {stale ? (
              <p role="status">
                {pin?.id}{' '}
                {current
                  ? `已更新（${{ claimed: '已领取', done: '已通过', open: '等待领取', review: '待确认' }[current.state]}），请重新选择。`
                  : '已移除，请重新选择。'}
              </p>
            ) : (
              <>
                {request && <RequestReview request={request} />}
                {request?.state === 'review' && !request.files_changed?.length && paths.length > 0 && (
                  <small>未回报文件清单，以下对比来自关联文件。</small>
                )}
                {s.is_demo ? (
                  <p>示例只读，无法比较本地文件。</p>
                ) : !paths.length ? (
                  <p>没有可对比的文件。</p>
                ) : !changed ? (
                  <p>暂无可审阅的改动。</p>
                ) : (
                  <DiffFiles
                    key={JSON.stringify([request?.id, request?.revision, base, s.head_commit])}
                    {...{ paths, base }}
                    read={actions.projectRequest}
                  />
                )}
              </>
            )}
          </section>
        )}
        <div hidden={review}>
          {plan && <p>规划蓝图 · 尚未绑定代码文件</p>}
          {result && result !== title(node) && (
            <div className={single ? 'quote danger' : 'quote'}>{result}</div>
          )}
          {description && <Description text={description} />}
          {index === null && cases.length > 1 && (
            <details>
              <summary>查看全部提示</summary>
              {cases.map((c, i) => (
                <p key={i}>
                  {c.condition}：{c.message}
                </p>
              ))}
            </details>
          )}
          <SourcePanel
            key={String(index)}
            {...{ node, files, original, hit, actions, record }}
            controls={
              <>
                {!s.is_demo && changed && (
                  <Button onClick={() => inspect(request)}>审改动 ({paths.length})</Button>
                )}
                {!s.is_demo && !compose && !host.readonly && (
                  <Button intent="primary" onClick={() => edit(true)}>
                    提要求
                  </Button>
                )}
                {host.canSendMessage && actions.transport.sendMessage && (
                  <SendToChat
                    text={chatMessage(s, board, node, single, request)}
                    send={(text) => actions.transport.sendMessage!(text)}
                  />
                )}
              </>
            }
          />
          <Runtime {...props} />
          {event && !props.overlayRun && actions.connection === 'connected' && (
            <small>
              {event.agent} 近期编辑关联文件
              {original?.shared_nodes?.length
                ? `，另有 ${original.shared_nodes.length} 个节点共用此位置`
                : ''}
              ，未确认具体改动行。
            </small>
          )}
          {scoped.map((r) => (
            <button className="request-link" key={r.id} onClick={() => inspect(r)}>
              {r.id} · {r.scope_label} ·{' '}
              {{ review: '审阅', open: '等待领取', claimed: '已领取', done: '已通过' }[r.state]}
            </button>
          ))}
        </div>
      </div>
      {s.is_demo ? (
        <p className="demo">示例只读，切换到本地项目即可提要求。</p>
      ) : review ? (
        request?.state === 'review' &&
        pin && <ReviewActions key={`${pin.id}:${pin.revision}`} {...{ request, actions }} />
      ) : (
        compose && (
          <IntentComposer
            key={String(index)}
            snapshot={s}
            projectContext={
              api
                ? `${projectPrompt(s)}\n若使用 HTTP，先 GET ${api}/api/boards?project_id=${encodeURIComponent(s.project_id)} 核对项目，每次请求均保留该项目参数。`
                : projectPrompt(s)
            }
            {...{ actions, board, node, index, scope, plan, drafts }}
            file={original}
            evidence={original && evidence?.key === previewKey(original) ? evidence : undefined}
            cancel={() => edit(false)}
          />
        )
      )}
    </aside>
  )
}
