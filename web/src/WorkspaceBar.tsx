import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowLeft, Boxes, Check, CircleAlert, Copy, Route, Send, TriangleAlert } from 'lucide-react'
import { BOARD_DIMENSIONS, type BoardDimension } from './pipeline'
import type { Hierarchy, Navigate } from './hierarchy'
import type { WorkContext, Highlight } from './workContext'
import { moduleKey, RUN_STATUS_LABELS } from './runs'
import { StatusDot, Button } from './ui'
import { driftSummary, syncMessage } from './model'
import { useHost } from './host'

export const dimensions = {
  journey: {
    name: '用户全流程',
    icon: Route,
    prompt: '从用户入口到每个操作的成功和失败结果，标出状态变化和幕后的代码步骤',
  },
  architecture: {
    name: '系统架构',
    icon: Boxes,
    prompt: '从入口到核心服务和数据存储，标清模块之间的调用关系',
  },
  runs: { name: '工作白盒', icon: Activity },
}
export type View = BoardDimension | 'runs'
interface Props {
  context: WorkContext
  graph: Hierarchy
  boardId?: string
  view: View
  switchTo: (view: View) => void
  go: Navigate
  highlight: Highlight
  timeline: (id: string) => void
  exit: () => void
  menu: string
  setMenu: (s: string) => void
}
export function WorkspaceBar(props: Props) {
  const { context, view, switchTo } = props
  return (
    <>
    <div className="map-nav">
      <div role="group" aria-label="视图维度" className="dimensions">
        {[...BOARD_DIMENSIONS, 'runs' as const].map((id) => {
          const { name, icon: Icon } = dimensions[id]
          return (
            <button key={id} aria-pressed={view === id} onClick={() => switchTo(id)}>
              <Icon size={16} />
              {name}
              {id === 'runs' && context.hasRunning && context.mode !== 'running' && (
                <StatusDot tone="running" label="有运行中任务" />
              )}
            </button>
          )
        })}
      </div>
      {view !== 'runs' && <Context {...props} />}
    </div>
    <DriftBar graph={props.graph} go={props.go} />
    </>
  )
}

/** Live drift summary (docs/CONTRACT.md §11.5). Hidden on the demo and when the map matches the code. */
type SyncStatus = 'idle' | 'busy' | 'sent' | 'copied' | 'send-failed' | 'copy-failed'
function DriftBar({ graph, go }: Pick<Props, 'graph' | 'go'>) {
  const host = useHost()
  const [status, setStatus] = useState<SyncStatus>('idle')
  const { missing, stale, first } = driftSummary(graph.snapshot)
  const message = syncMessage(graph.snapshot)
  // Success fades; a failure stays until the user copies by hand or closes it.
  useEffect(() => {
    if (status !== 'sent' && status !== 'copied') return
    const timer = window.setTimeout(() => setStatus('idle'), 2400)
    return () => clearTimeout(timer)
  }, [status])
  // A different project or prompt starts clean.
  useEffect(() => setStatus('idle'), [message])
  if (!missing && !stale) return null
  const parts = [missing && `${missing} 处源码缺失`, stale && `${stale} 处源码已变`].filter(Boolean).join(' · ')
  const send = host.capabilities.canSendMessage && host.sendMessage
  async function sync() {
    if (status === 'busy') return
    setStatus('busy')
    try {
      if (send) await host.sendMessage!(message)
      else await navigator.clipboard.writeText(message)
      setStatus(send ? 'sent' : 'copied')
    } catch {
      // Never resend on its own: the host may already have received it.
      setStatus(send ? 'send-failed' : 'copy-failed')
    }
  }
  const failed = status === 'send-failed' || status === 'copy-failed'
  const label =
    status === 'busy'
      ? send
        ? '发送中…'
        : '复制中…'
      : status === 'sent'
        ? '已发送'
        : status === 'copied'
          ? '已复制'
          : failed
            ? send
              ? '发送失败'
              : '复制失败'
            : send
              ? '让 AI 同步'
              : '复制同步指令'
  return (
    <>
    <div className="drift-bar" role="status" data-missing={missing > 0} data-sync={status}>
      <button
        className="drift-jump"
        title={first ? '跳到第一处，查看具体原因' : undefined}
        disabled={!first}
        onClick={() => first && go(first.board_id, first.node_id)}
      >
        <TriangleAlert size={15} aria-hidden="true" />
        <span>{parts}</span>
      </button>
      <Button
        intent="quiet"
        className="drift-sync"
        title={message}
        aria-label={`${label}：${message}`}
        aria-busy={status === 'busy'}
        disabled={status === 'busy'}
        onClick={sync}
      >
        {status === 'sent' || status === 'copied' ? (
          <Check size={15} aria-hidden="true" />
        ) : failed ? (
          <CircleAlert size={15} aria-hidden="true" />
        ) : send ? (
          <Send size={15} aria-hidden="true" />
        ) : (
          <Copy size={15} aria-hidden="true" />
        )}
        <span>{label}</span>
      </Button>
    </div>
    {failed && <SyncFallback text={message} sendFailed={status === 'send-failed'} close={() => setStatus('idle')} />}
    </>
  )
}

/** Manual fallback when the host refused the message or the clipboard is blocked. */
function SyncFallback({ text, sendFailed, close }: { text: string; sendFailed: boolean; close: () => void }) {
  const [note, setNote] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNote('已复制，请粘贴到 AI 对话')
    } catch {
      // Clipboard blocked as well: select the text so Ctrl/⌘+C works.
      box.current?.focus()
      box.current?.select()
      setNote('已选中全文，请按 Ctrl+C 或 ⌘C 复制')
    }
  }
  return (
    <div className="drift-fallback" role="alert">
      <p>
        {sendFailed
          ? '对话没有接收这条同步指令。未自动重发，请复制后粘贴到 AI 对话：'
          : '无法写入剪贴板。请手动复制下面的同步指令，粘贴到 AI 对话：'}
      </p>
      <textarea
        ref={box}
        readOnly
        aria-label="同步指令"
        value={text}
        rows={3}
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="drift-fallback-actions">
        <Button intent="quiet" onClick={copy}>
          <Copy size={15} aria-hidden="true" />
          手动复制
        </Button>
        <Button intent="quiet" onClick={close}>
          关闭
        </Button>
      </div>
      {note && <small role="status">{note}</small>}
    </div>
  )
}
function Context({ context, graph, boardId, highlight, timeline, exit, go, menu, setMenu }: Props) {
  const { run, mode, modules, phase, others } = context
  const { boards, is_demo } = graph.snapshot
  const more = (label: string) => (
    <Button aria-expanded={menu === 'work'} onClick={() => setMenu(menu === 'work' ? '' : 'work')}>
      {label}
    </Button>
  )
  if (mode === 'edit') {
    const { event, nodes } = graph.edits[0]
    return (
      <div className="context">
        {event.agent} 近期编辑了关联文件
        {more(nodes.length > 1 ? `关联 ${nodes.length} 处` : '查看关联')}
        {menu === 'work' && (
          <div className="popover">
            {graph.edits.map(({ event, nodes }) => (
              <div key={event.id}>
                <small>{event.agent} · 未确认具体改动行</small>
                {nodes.map(({ board, node }) => (
                  <button key={board.board_id + node.id} onClick={() => go(board.board_id, node.id)}>
                    {board.title} / {node.short_title || node.title}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }
  if (!run) return null
  if (mode === 'replay') {
    const ids = [...new Set(modules.map((m) => m.board_id))]
    return (
      <div className="context replay" aria-label="工作回放">
        <Button intent="quiet" onClick={() => timeline(run.id)}>
          <ArrowLeft size={15} />
          返回工作
        </Button>
        <span>
          当前图 {modules.filter((m) => m.board_id === boardId).length} · 共 {modules.length}
        </span>
        {ids.length > 1 && (
          <select aria-label="切换画布" value={boardId} onChange={(e) => highlight(run, e.target.value)}>
            {ids.map((id) => (
              <option value={id} key={id}>
                {boards[id].title} ({modules.filter((m) => m.board_id === id).length})
              </option>
            ))}
          </select>
        )}
        <Button onClick={exit}>退出回放</Button>
      </div>
    )
  }
  const live = mode === 'running'
  const moduleButton = (m: (typeof modules)[number]) => (
    <Button
      key={moduleKey(m)}
      title={m.inferred ? `${m.title}（目录推测）` : m.title}
      onClick={() => highlight(run, m.board_id, m.node_id, !is_demo, phase)}
    >
      {m.inferred && <small>推测 · </small>}
      {m.title}
    </Button>
  )
  const extra = modules.length - 1 + others.length
  return (
    <div className="context">
      <Button intent="quiet" onClick={() => timeline(run.id)}>
        <StatusDot tone={run.status} />
        {run.harness}{' '}
        {live
          ? phase?.status === 'running'
            ? `正在${{ explore: '调研', implement: '改造', verify: '验证', review: '复核', execute: '执行', other: '处理' }[phase.kind]}`
            : '本次涉及'
          : `近期${RUN_STATUS_LABELS[run.status]}`}
      </Button>
      {moduleButton(modules[0])}
      {extra > 0 && more(`+${extra}`)}
      {menu === 'work' && extra > 0 && (
        <div className="popover">
          {modules.slice(1).map(moduleButton)}
          {others.map((r) => (
            <button key={r.id} onClick={() => timeline(r.id)}>
              {r.harness} · {RUN_STATUS_LABELS[r.status]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
