import { Route, Boxes } from 'lucide-react'
import type { SnapshotPayload, MacroPhase } from './pipeline'
import { linked, moduleKey, activityLabel, type WorkRun } from './runs'
import { Button } from './ui'
import type { Highlight } from './workContext'
import { useHost } from './host'

export function ModuleList({
  run,
  snapshot,
  phase,
  highlight,
  online,
}: {
  run: WorkRun
  snapshot: SnapshotPayload
  phase?: MacroPhase
  highlight: Highlight
  online: boolean
}) {
  const modules = phase ? phase.modules : run.touched_modules
  const readonly = useHost().capabilities.readonly
  const action =
    run.status === 'running'
      ? online
        ? '干涉此模块'
        : '提要求'
      : run.status === 'error'
        ? '请 AI 修复'
        : '提后续要求'
  if (!modules.length) return null
  return (
    <section className="work-modules" aria-label={phase ? '阶段涉及模块' : '本次全部模块'}>
      {modules.map((m) => {
        const journey = m.dimension === 'journey',
          Icon = journey ? Route : Boxes
        return (
          <article
            data-module={JSON.stringify([run.id, !!phase, moduleKey(m)])}
            key={moduleKey(m)}
            className="work-module"
          >
            <Icon size={18} />
            <strong>{m.title}</strong>
            <small>
              {[
                journey ? '用户全流程' : '系统架构',
                m.inferred ? '目录推测' : '',
                phase && activityLabel(m, phase, online && run.status === 'running'),
                `${m.span_count} 次`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {linked(snapshot.boards, m) ? (
              <div className="row">
                <Button
                  data-action="locate"
                  onClick={() => highlight(run, m.board_id, m.node_id, false, phase)}
                >
                  看位置
                </Button>
                {!snapshot.is_demo && !readonly && (
                  <Button
                    data-action="intervene"
                    intent="quiet"
                    onClick={() => highlight(run, m.board_id, m.node_id, true, phase)}
                  >
                    {action}
                  </Button>
                )}
              </div>
            ) : (
              <small>已不在当前地图中</small>
            )}
          </article>
        )
      })}
    </section>
  )
}
