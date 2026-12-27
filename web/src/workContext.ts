import { useEffect, useMemo, useState } from 'react'
import { hierarchy, relations, type Hierarchy } from './hierarchy'
import type { Connection } from './useBoards'
import { focusPhase, linked, type WorkRun } from './runs'
import type { MacroPhase, SnapshotPayload } from './pipeline'

export type Highlight = (
  run: WorkRun,
  boardId: string,
  nodeId?: string,
  intervene?: boolean,
  phase?: MacroPhase,
) => void
export type WorkContext = ReturnType<typeof workContext>
export function workContext(
  graph: Hierarchy,
  runs: WorkRun[],
  replay: WorkRun | undefined,
  connection: Connection,
  now: number,
) {
  const { boards, requests } = graph.snapshot
  const valid = (run: WorkRun) => run.touched_modules.filter((m) => linked(boards, m))
  const recent = runs.filter(
    (r) => r.status === 'running' || Date.parse(r.ended_at || r.updated_at) + 90000 > now,
  )
  const available = recent.filter((r) => valid(r).length)
  const online = connection === 'connected'
  const run = replay ?? (online ? available[0] : undefined)
  const all = run ? valid(run) : []
  const current = run && !replay ? focusPhase(run.phases) : undefined
  const phase = current?.modules.some((m) => linked(boards, m)) ? current : undefined
  const modules = phase ? phase.modules.filter((m) => linked(boards, m)) : all
  const mode = replay
    ? 'replay'
    : !online
      ? 'offline'
      : run?.status === 'running'
        ? 'running'
        : run
          ? 'recent'
          : graph.edits.length
            ? 'edit'
            : 'idle'
  const reviews = requests.filter((r) => r.state === 'review')
  return {
    mode,
    run,
    runId: run?.id,
    phaseId: phase?.id,
    phase,
    modules,
    connection,
    reviews,
    reviewCount: reviews.length,
    hasRunning: online && runs.some((r) => r.status === 'running'),
    others: available.slice(1),
    expires: Math.min(
      ...recent
        .filter((r) => r.status !== 'running')
        .map((r) => Date.parse(r.ended_at || r.updated_at) + 90000),
      ...graph.edits.map((e) => Date.parse(e.event.timestamp) + 90000),
    ),
  }
}

// A single wakeup when a visible signal expires; relative clocks live inside the run list.
export function useWorkspaceContext(
  snapshot: SnapshotPayload,
  runs: WorkRun[],
  replay: WorkRun | undefined,
  connection: Connection,
) {
  const [expiry, refresh] = useState(0)
  const structure = useMemo(() => relations(snapshot.boards), [snapshot.boards])
  const graph = useMemo(() => hierarchy(snapshot, structure, Date.now()), [snapshot, structure, expiry])
  const context = useMemo(
    () => workContext(graph, runs, replay, connection, Date.now()),
    [graph, runs, replay, connection],
  )
  const { expires } = context
  useEffect(() => {
    if (!Number.isFinite(expires)) return
    const timer = setTimeout(() => refresh((v) => v + 1), Math.max(1, expires - Date.now() + 1))
    return () => clearTimeout(timer)
  }, [expires])
  return { context, graph }
}
