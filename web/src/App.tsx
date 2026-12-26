import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, FileCode2, Layers, Search } from 'lucide-react'
import { BoardHeader } from './BoardHeader'
import { OutlineSidebar } from './OutlineSidebar'
import { FlowWorkspace } from './FlowWorkspace'
import { Discovery, DiscoveryDetail } from './Discovery'
import { GlobalSearch } from './GlobalSearch'
import { NodeInspector } from './NodeInspector'
import { hierarchy } from './hierarchy'
import type { PipelineBoard, SearchHit, SnapshotPayload } from './pipeline'
import { switchedMessage, useBoards, type BoardActions } from './useBoards'

interface Selection {
  board?: string
  node?: string
  discovery?: boolean
  hit?: SearchHit
  sequence: number
}

function Overview({
  snapshot,
  board,
  goSearch,
  discover,
}: {
  snapshot: SnapshotPayload
  board?: PipelineBoard
  goSearch: () => void
  discover: () => void
}) {
  const states = board?.nodes.map((n) => snapshot.node_freshness[`${board.board_id}:${n.id}`]?.state) ?? []
  const entries = snapshot.is_demo ? [] : (snapshot.cold_start?.entries ?? [])
  const alerts = [states.filter((s) => s === 'stale').length, states.filter((s) => s === 'missing').length]
  const anchored = board?.nodes.filter((n) => n.anchors?.length).length ?? 0
  return (
    <div className="overview">
      <Layers size={22} />
      <h2>{board ? '画布概览' : '项目概览'}</h2>
      <p>
        {board?.description ||
          (board ? '选择一个模块，查看行为、源码与上下游。' : '选择一个入口或报错，在这里核对真实源码。')}
      </p>
      {board && (
        <section>
          <h3>
            <FileCode2 size={15} />
            源码锚点
          </h3>
          <p>
            {anchored} / {board.nodes.length} 个节点关联源码
          </p>
          {alerts.some(Boolean) && (
            <p className="notice">
              {[alerts[0] && `${alerts[0]} 待核对`, alerts[1] && `${alerts[1]} 定位失效`]
                .filter(Boolean)
                .join(' / ')}
            </p>
          )}
        </section>
      )}
      {!!entries.length && (
        <section>
          <h3>扫描入口</h3>
          {entries.slice(0, 3).map((e) => (
            <p key={e.id}>{e.label}</p>
          ))}
          <button className="link" onClick={discover}>
            查看扫描发现 <ArrowUpRight size={14} />
          </button>
        </section>
      )}
      <button className="btn" onClick={goSearch}>
        <Search size={16} />
        搜索报错或功能 <kbd>⌘ K</kbd>
      </button>
    </div>
  )
}

function ProjectWorkspace({ snapshot, actions }: { snapshot: SnapshotPayload; actions: BoardActions }) {
  const graph = useMemo(() => hierarchy(snapshot), [snapshot])
  const [drafts] = useState(() => new Map<string, string>())
  const [selection, setSelection] = useState<Selection>({ sequence: 0 })
  const [outline, setOutline] = useState(() => window.innerWidth > 1050)
  const [search, setSearch] = useState(false)
  const board = !selection.discovery ? (snapshot.boards[selection.board ?? ''] ?? graph.roots[0]) : undefined
  const node = board?.board_id === selection.board ? board?.nodes.find((n) => n.id === selection.node) : undefined
  const navigate = (id: string, nodeId?: string, hit?: SearchHit) =>
    setSelection((prev) => ({ board: id, node: nodeId, hit, sequence: prev.sequence + 1 }))
  const discover = () => setSelection((prev) => ({ discovery: true, sequence: prev.sequence + 1 }))
  const openSearch = () => setSearch(true)
  const choose = (hit: SearchHit) => {
    setSearch(false)
    if (hit.board_id && hit.node_id && snapshot.boards[hit.board_id]?.nodes.some((n) => n.id === hit.node_id))
      navigate(hit.board_id, hit.node_id, hit)
    else if (hit.anchor && !snapshot.is_demo)
      setSelection((prev) => ({ discovery: true, hit, sequence: prev.sequence + 1 }))
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const typing = target?.matches('input, textarea, select, [contenteditable=true]')
      if (
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') ||
        (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey)
      ) {
        e.preventDefault()
        setSearch(true)
      } else if (e.key === 'Escape' && !search && !typing && (node || selection.hit) && !e.defaultPrevented) {
        setSelection((prev) => ({ ...prev, node: undefined, hit: undefined }))
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [search, node, selection.hit])
  return (
    <div className="app-shell">
      <BoardHeader
        graph={graph}
        actions={actions}
        navigate={navigate}
        discover={discover}
        search={openSearch}
        toggle={() => setOutline(!outline)}
      />
      {actions.projectChanged && (
        <div className="notice row" role="alert">
          {switchedMessage}
          <button className="link ml-auto" onClick={actions.dismissChange}>
            知道了
          </button>
        </div>
      )}
      <div className="shell-grid" data-outline={outline}>
        {outline && (
          <OutlineSidebar
            graph={graph}
            path={graph.trail(board)}
            selected={node?.id}
            navigate={navigate}
            discover={discover}
          />
        )}
        {board ? (
          <FlowWorkspace key={board.board_id} graph={graph} board={board} selected={node?.id} navigate={navigate} />
        ) : (
          <Discovery snapshot={snapshot} choose={choose} selected={selection.hit} rescan={actions.rescanProject} />
        )}
        <aside className="inspector" aria-label="详情工作台" key={selection.sequence}>
          {node && board ? (
            <NodeInspector
              graph={graph}
              board={board}
              node={node}
              drafts={drafts}
              navigate={navigate}
              actions={actions}
              hit={selection.hit}
            />
          ) : selection.hit?.anchor && !board ? (
            <DiscoveryDetail projectRequest={actions.projectRequest} hit={selection.hit} snapshot={snapshot} />
          ) : (
            <Overview snapshot={snapshot} board={board} goSearch={openSearch} discover={discover} />
          )}
        </aside>
      </div>
      {search && (
        <GlobalSearch
          projectRequest={actions.projectRequest}
          graph={graph}
          close={() => setSearch(false)}
          choose={choose}
        />
      )}
    </div>
  )
}

export function App() {
  const actions = useBoards()
  if (!actions.snapshot)
    return (
      <p className="boot" role="status">
        {actions.failed ? '暂时无法连接 Glasspipe 服务，正在重试。' : '正在读取项目地图…'}
      </p>
    )
  return <ProjectWorkspace key={actions.snapshot.project_id} snapshot={actions.snapshot} actions={actions} />
}
