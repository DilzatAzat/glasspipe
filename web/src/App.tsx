import { useCallback, useEffect, useMemo, useState } from 'react'
import { ExplorerView } from './ExplorerView'
import type { View } from './pipeline'
import { BoardHeader } from './BoardHeader'
import { hierarchy } from './hierarchy'
import { NodeDrawer } from './NodeDrawer'
import { OutlineSidebar } from './OutlineSidebar'
import { PipelineCanvas } from './PipelineCanvas'
import { useBoards } from './useBoards'

const narrow = window.matchMedia('(max-width: 1100px)')

export function App() {
  const { boards, projectName, connection, failed, activity, receiveNotes } = useBoards()
  const [view, setView] = useState<View>('explorer')
  const graphMode = view === 'graph'
  const [drafts] = useState(() => new Map<string, string>())
  const [outline, setOutline] = useState(!narrow.matches)
  const [activeId, setActiveId] = useState('live')
  const [selectedId, setSelectedId] = useState<string>()
  const close = useCallback(() => setSelectedId(undefined), [])
  const graph = useMemo(() => hierarchy(boards, activity), [boards, activity])
  const current = graph.byId.get(activeId) ?? graph.roots[0] ?? graph.byId.values().next().value
  const path = useMemo(() => graph.trail(current), [graph, current])
  const summaries = useMemo(() => graph.rollups(path), [graph, path])
  const target = current?.nodes.find(n => n.id === selectedId)
  const selected = target ?? (graphMode ? undefined : current?.nodes[0])
  const inspector = selected && {
    node: selected, projectName, path, graphMode, navigate: switchBoard, receiveNotes, drafts,
    match: graph.matches.get(selected), summary: summaries.get(selected.id),
  }

  useEffect(() => {
    const resize = () => setOutline(!narrow.matches)
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [])

  // A replacement snapshot can remove the viewed board or the inspected node.
  useEffect(() => {
    if (current && current.board_id !== activeId) {
      setActiveId(current.board_id)
      close()
    } else if (!target) close()
  }, [current, activeId, target, close])

  function switchBoard(id: string, nodeId?: string) {
    if (narrow.matches) setOutline(false)
    setSelectedId(nodeId)
    setActiveId(id)
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <BoardHeader projectName={projectName} boards={graph.roots} path={path} onSwitch={switchBoard} connection={connection}
        view={view} onView={next => { setSelectedId(selected?.id); setView(next) }}
        activity={activity} outline={outline} toggleOutline={() => setOutline(!outline)} />
      <div className="relative flex min-h-0 flex-1" key={projectName}>
        <OutlineSidebar graph={graph} path={path} selected={selected?.id} navigate={switchBoard} visible={graphMode && outline} />
        <main className="relative min-w-0 flex-1 overflow-clip" data-details={!!selected}>
          {current && !graphMode ? (
            <ExplorerView graph={graph} path={path} inspector={inspector} navigate={switchBoard} />
          ) : current ? (
            <PipelineCanvas board={current} open={setSelectedId} selected={selected?.id} close={close}
              summaries={summaries} navigate={switchBoard} matches={graph.matches} />
          ) : (
            <div role="status" className="empty-state grid h-full place-items-center px-6 text-center text-sm text-slate-600">
              {boards ? '暂无画布，等待同步项目架构。' : failed || connection === 'disconnected'
                ? '暂时无法加载画布，请检查后端连接。恢复后将自动同步。' : '正在同步画布…'}
            </div>
          )}
          {graphMode && <NodeDrawer key={current?.board_id} inspector={inspector} close={close} />}
        </main>
      </div>
    </div>
  )
}
