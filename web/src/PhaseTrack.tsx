import type { MacroPhase } from './pipeline'
import { SPAN_STATUS_SYMBOLS, SPAN_STATUS_LABELS, formatDuration, type WorkRun } from './runs'
export function PhaseTrack({
  run,
  phase,
  choose,
}: {
  run: WorkRun
  phase: MacroPhase
  choose: (p: MacroPhase) => void
}) {
  const { summary, detail } = phase
  const unique =
    summary && !summary.includes(phase.title) && !phase.modules.some((m) => summary.includes(m.title))
  return (
    <>
      <div className="phase-track" data-count={run.phases.length} role="group" aria-label="工作阶段">
        {run.phases.map((p, i) => (
          <button
            key={p.id}
            data-tone={p.status}
            aria-pressed={p === phase}
            title={p.detail || p.summary}
            onClick={() => choose(p)}
            aria-label={`第 ${i + 1} 步 ${p.title} · ${SPAN_STATUS_LABELS[p.status]}`}
          >
            <span>{i + 1}</span>
            {p.title}
            <b>{SPAN_STATUS_SYMBOLS[p.status]}</b>
          </button>
        ))}
      </div>
      <div className="phase-note">
        {unique && <p>{summary}</p>}
        {detail && detail !== summary && detail !== phase.title && (
          <details key={phase.id}>
            <summary>阶段详情</summary>
            <p>{detail}</p>
          </details>
        )}
        <small>{[formatDuration(phase.duration_ms), phase.cost_label].filter(Boolean).join(' · ')}</small>
      </div>
    </>
  )
}
