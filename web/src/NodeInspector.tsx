import { useState } from 'react'
import { ArrowLeft, ArrowRight, ChevronRight, FileCode2, GitFork, X } from 'lucide-react'
import { CodePreview } from './CodePreview'
import {
  errorIndex,
  invalid,
  location,
  previewKey,
  targetFor,
  targets,
  targetKey,
  unavailable,
  type Evidence,
} from './anchors'
import { HandoffBox } from './HandoffBox'
import { KindBadge } from './NodeCard'
import { Ticker } from './LiveStream'
import { latestEdit, type Hierarchy, type Navigate } from './hierarchy'
import type { FreshnessState, PipelineBoard, PipelineNode, SearchHit } from './pipeline'
import type { BoardActions } from './useBoards'
import { edgeNames } from './routes'

interface Props {
  graph: Hierarchy
  board: PipelineBoard
  node: PipelineNode
  hit?: SearchHit
  actions: BoardActions
  navigate: Navigate
  drafts: Map<string, string>
}
export function NodeInspector({ graph, board, node, hit, actions, navigate, drafts }: Props) {
  const snapshot = graph.snapshot
  const key = `${board.board_id}:${node.id}`
  const path = graph.trail(board)
  const child = graph.children.get(node)
  const fresh = snapshot.node_freshness[key]
  const activity = snapshot.live_activity?.node_matches?.[key]
  const edit = latestEdit(activity?.live_events)
  const dirty = activity?.dirty_files ?? []
  const anchors = targets(node, fresh)
  const [branch, setBranch] = useState(() => node.error_cases?.[errorIndex(node, hit)])
  // Do not silently retarget a handoff when a WS patch reorders error cases.
  const scope =
    node.error_cases?.findIndex(
      (e) => branch && e.condition === branch.condition && e.message === branch.message && e.code === branch.code,
    ) ?? -1
  const [choice, setChoice] = useState<string>()
  const selectedAnchor = anchors.find((a) => targetKey(a) === choice)
  const [jump, setJump] = useState(0)
  const [pickedLine, setPickedLine] = useState<{ key: string; line: number }>()
  const [evidence, setEvidence] = useState<Evidence>()
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<{ state?: FreshnessState; text: string }>()
  const error = node.error_cases?.[scope]
  const target = targetFor(selectedAnchor ? [selectedAnchor] : anchors, error, jump ? undefined : hit?.anchor)
  const explicitLine = target && pickedLine?.key === previewKey(target) ? pickedLine.line : undefined
  const sourceKey = target && previewKey(target, explicitLine)
  const edges = board.edges.filter((e) => e.source === node.id || e.target === node.id)
  function select(index: number, anchor?: number) {
    setBranch(node.error_cases?.[index])
    setChoice(anchor === undefined ? undefined : targetKey(anchors[anchor]))
    setPickedLine(undefined)
    setEvidence(undefined)
    setJump((seq) => seq + 1)
  }
  async function verify() {
    setChecking(true)
    setResult(undefined)
    try {
      const verified = await actions.verifyNode(board.board_id, node.id)
      if (verified?.state === 'stale' && (!verified.reason || /未提交|dirty/i.test(verified.reason))) {
        setResult({ state: 'stale', text: '已更新核对基线；当前仍有未提交改动，提交或还原后即转为已对齐' })
      } else if (verified?.state === 'ok') {
        setResult({ state: 'ok', text: '已更新核对基线，源码已对齐。' })
      } else {
        setResult({
          state: verified?.state,
          text: `已更新核对基线${verified?.reason ? `；${verified.reason}` : ''}`,
        })
      }
    } catch (e) {
      setResult({ text: e instanceof Error ? e.message : '核对失败' })
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      <div className="inspector-heading">
        <div className="row">
          <KindBadge kind={node.kind} />
          <span className="meta">{node.layer}</span>
          <button className="icon-button ml-auto" aria-label="关闭详情" onClick={() => navigate(board.board_id)}>
            <X size={16} />
          </button>
        </div>
        <h2>{node.title}</h2>
        <p className="crumbs">{path.map((b) => b.title).join(' › ')}</p>
        {child && (
          <button className="link" onClick={() => navigate(child.board_id)}>
            展开行为路线 <ChevronRight size={14} />
            {child.nodes.length}
          </button>
        )}
        {!snapshot.is_demo && fresh?.state === 'stale' && (
          <div className="notice">
            代码已改{fresh.reason && `（${fresh.reason}）`} · 待核对
            <button className="link" onClick={verify} disabled={checking}>
              标记已核对
            </button>
          </div>
        )}
        {result && (!result.state || result.state === fresh?.state) && <p role="status">{result.text}</p>}
        {!snapshot.is_demo && fresh?.state === 'unverified' && (
          <div className="notice">
            尚未校验 · {fresh.reason || anchors.find((a) => a.issue)?.issue || '请核对源码'}
          </div>
        )}
        {fresh?.state === 'missing' && (
          <div className="notice danger">定位失效 · {fresh.reason || '请重新绑定源码锚点'}</div>
        )}
        {edit && <Ticker event={edit} />}
        {!!dirty.length && (
          <details>
            <summary>未提交改动 · {dirty.length} 文件</summary>
            {dirty.map((f) => (
              <code key={f}>{f}</code>
            ))}
          </details>
        )}
      </div>
      {node.trigger ||
      node.outcome ||
      node.spec?.responsibility ||
      node.spec?.inputs?.length ||
      node.spec?.outputs?.length ? (
        <section className="spec">
          {node.trigger && (
            <p>
              <b>触发</b>
              {node.trigger}
            </p>
          )}
          {node.outcome && (
            <p>
              <b>产出</b>
              {node.outcome}
            </p>
          )}
          {node.spec?.responsibility && (
            <p>
              <b>职责</b>
              {node.spec.responsibility}
            </p>
          )}
          {!!node.spec?.inputs?.length && (
            <p>
              <b>输入</b>
              {node.spec.inputs.join('、')}
            </p>
          )}
          {!!node.spec?.outputs?.length && (
            <p>
              <b>输出</b>
              {node.spec.outputs.join('、')}
            </p>
          )}
        </section>
      ) : null}
      {!!edges.length && (
        <section className="relations">
          <h3>
            <GitFork size={15} />
            上下游关系
          </h3>
          {edges.map((e) => {
            const from = e.target === node.id
            const target = board.nodes.find((n) => n.id === (from ? e.source : e.target))
            const Icon = from ? ArrowLeft : ArrowRight
            return (
              target && (
                <button key={e.id} onClick={() => navigate(board.board_id, target.id)}>
                  <Icon size={14} />
                  {target.title} {e.label || e.kind ? `（${e.label || edgeNames[e.kind!]}）` : ''}
                </button>
              )
            )
          })}
        </section>
      )}
      {!!node.error_cases?.length && (
        <section className="cases">
          <h3>异常返回 · {node.error_cases.length}</h3>
          {node.error_cases.map((e, i) => (
            <button key={i} aria-pressed={i === scope} onClick={() => select(i)}>
              <strong>
                {e.code} {e.condition}
              </strong>
              <code>{e.message}</code>
              {e.suggestion && <p>建议：{e.suggestion}</p>}
              {!snapshot.is_demo && !!anchors.length && <span>定位源码 ↘</span>}
            </button>
          ))}
        </section>
      )}
      {!snapshot.is_demo && (
        <section className="source-section">
          <h3>
            <FileCode2 size={15} />
            源码定位
          </h3>
          {!anchors.length && <p className="meta">暂无源码锚点</p>}
          {(anchors.length > 1 || anchors.some(invalid)) &&
            anchors.map((a, i) => (
              <button
                className="anchor"
                key={i}
                disabled={unavailable(a)}
                title={a.note || a.text}
                onClick={() => select(scope, i)}
              >
                <code>
                  {location(a.path, a.focus_line)} {a.symbol}
                </code>
                {invalid(a) && <span className="danger">{a.issue || '定位失效'}</span>}
              </button>
            ))}
          {target && !unavailable(target) && (
            <CodePreview
              key={sourceKey}
              projectRequest={actions.projectRequest}
              explicitLine={explicitLine}
              onLine={(line) => setPickedLine({ key: previewKey(target), line })}
              jump={jump}
              errorCase={!!error}
              target={target}
              onEvidence={setEvidence}
              reveal={!!jump || !!hit?.anchor || !!error}
            />
          )}
        </section>
      )}
      <HandoffBox
        drafts={drafts}
        scopeChanged={!!branch && scope < 0}
        node={node}
        snapshot={snapshot}
        path={path}
        anchors={anchors}
        scope={scope}
        select={select}
        evidence={target && !unavailable(target) && evidence?.key === sourceKey ? evidence : undefined}
        saveNote={actions.saveNote}
      />
    </>
  )
}
