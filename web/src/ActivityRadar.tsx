import { Activity } from 'lucide-react'
import type { LiveActivity } from './pipeline'
import { latestEdit } from './hierarchy'
import { LiveStream, Ticker } from './LiveStream'

export function ActivityRadar({
  activity,
  open,
  toggle,
}: {
  activity: LiveActivity
  open: boolean
  toggle: () => void
}) {
  const edit = latestEdit(activity.live_events)
  const files = activity.dirty_files ?? []
  return (
    <div className="popover-host">
      <button className="activity-trigger row" onClick={toggle} aria-expanded={open} aria-label="本地活动">
        {edit || files.length ? (
          <Ticker event={edit} text={`未提交改动 · ${files.length} 文件`} />
        ) : (
          <>
            <Activity size={16} />
            本地活动
          </>
        )}
      </button>
      {open && (
        <section className="popover activity-panel">
          <h3>未提交改动 · {files.length} 文件</h3>
          {files.map((f) => (
            <code key={f}>{f}</code>
          ))}
          {!!activity.live_events?.length && (
            <>
              <h3>近期工具调用</h3>
              <LiveStream events={activity.live_events} />
            </>
          )}
          {!!activity.recent_commits?.length && (
            <>
              <h3>最近提交</h3>
              {activity.recent_commits.map((c) => (
                <p key={c.hash}>
                  <code>{c.hash.slice(0, 7)}</code> {c.subject}
                </p>
              ))}
            </>
          )}
        </section>
      )}
    </div>
  )
}
