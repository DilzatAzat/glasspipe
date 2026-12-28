import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { BoardActions } from './useBoards'
import type { SnapshotPayload } from './pipeline'
import { Badge, Button } from './ui'
import {
  formatDuration,
  formatRelativeTime,
  runDurationMs,
  presentRun,
  linked,
  RUN_STATUS_LABELS,
  type WorkRun,
} from './runs'
import type { Highlight } from './workContext'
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
export function RunStatus({ run, actions }: { run: WorkRun; actions: BoardActions }) {
  return (
    <Badge tone={run.status}>
      {run.status === 'running' && actions.connection !== 'connected'
        ? '上次进行中'
        : RUN_STATUS_LABELS[run.status]}
    </Badge>
  )
}
export function RunTime({ run, relative = false }: { run: WorkRun; relative?: boolean }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!relative && run.status !== 'running') return
    const timer = setInterval(() => tick((x) => x + 1), relative ? 15000 : 3000)
    return () => clearInterval(timer)
  }, [relative, run.status])
  return <small>{relative ? formatRelativeTime(run.updated_at) : formatDuration(runDurationMs(run))}</small>
}
export function WorkSummary({
  run,
  snapshot,
  actions,
  highlight,
}: {
  run: WorkRun
  snapshot: SnapshotPayload
  actions: BoardActions
  highlight: Highlight
}) {
  const { result, notes } = presentRun(run)
  // Older snapshots repeat the phase track instead of reporting an outcome.
  const headline = run.macro_summary && !run.macro_summary.includes('→') ? run.macro_summary : result
  const modules = run.touched_modules.filter((m) => linked(snapshot.boards, m))
  const boards = [...new Set(modules.map((m) => m.board_id))]
  const [target, setTarget] = useState('')
  const current = boards.includes(target) ? target : boards[0]
  return (
    <div className="work-overview">
      <div className="overview-main">
        <div className="row wrap">
          <strong>{run.harness}</strong>
          <RunStatus {...{ run, actions }} />
          <RunTime run={run} />
          {run.total_cost_label && <small>{run.total_cost_label}</small>}
          {notes && <small>{notes}</small>}
          {!snapshot.is_demo && !actions.transport.capabilities.readonly && run.source !== 'session' && (
            <DeleteRun {...{ run, actions }} />
          )}
        </div>
        <h1>
          {run.status === 'running' && actions.connection !== 'connected' ? '断开前：' : ''}
          {headline}
        </h1>
      </div>
      {current && (
        <div className="map-picker">
          <Button onClick={() => highlight(run, current)}>
            看地图 · 共 {modules.length}
            {boards.length > 1
              ? ` / 当前 ${modules.filter((m) => m.board_id === current).length}`
              : ' 个模块'}
          </Button>
          {boards.length > 1 && (
            <select aria-label="选择画布" value={current} onChange={(e) => setTarget(e.target.value)}>
              {boards.map((id) => (
                <option key={id} value={id}>
                  {snapshot.boards[id].title} ({modules.filter((m) => m.board_id === id).length})
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  )
}
