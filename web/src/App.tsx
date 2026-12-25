import { useCallback, useEffect, useState } from 'react'
import { BoardHeader } from './BoardHeader'
import { NodeDrawer } from './NodeDrawer'
import { PipelineCanvas } from './PipelineCanvas'
import { useBoards } from './useBoards'

export function App() {
  const { boards, projectName, connection, failed } = useBoards()
  const [activeId, setActiveId] = useState('live')
  const [selectedId, setSelectedId] = useState<string>()
  const close = useCallback(() => setSelectedId(undefined), [])
  const tabs = Object.values(boards ?? {}).sort((a, b) =>
    Number(b.board_id === 'live') - Number(a.board_id === 'live'))
  const current = tabs.find(b => b.board_id === activeId) ?? tabs[0]
  const selected = current?.nodes.find(n => n.id === selectedId)

  useEffect(() => {
    if (!selected) close()
  }, [selected, close])

  function switchBoard(id: string) {
    if (current?.board_id === id) return
    close()
    setActiveId(id)
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <BoardHeader projectName={projectName} boards={tabs} current={current} onSwitch={switchBoard} connection={connection} />
      <main key={projectName} className="relative min-h-0 flex-1 overflow-clip" data-details={!!selected}>
        {current ? (
          <PipelineCanvas board={current} open={setSelectedId} selected={selected?.id} close={close} />
        ) : (
          <div role="status" className="empty-state grid h-full place-items-center px-6 text-center text-sm text-slate-600">
            {boards ? '暂无画布，等待同步项目架构。' : failed || connection === 'disconnected'
              ? '暂时无法加载画布，请检查后端连接。恢复后将自动同步。' : '正在同步画布…'}
          </div>
        )}
        <NodeDrawer node={selected} close={close} />
      </main>
    </div>
  )
}
