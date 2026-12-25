import { useEffect, useRef } from 'react'
import { ArrowLeft, Bot, ChevronRight, Columns3, Folder, Layers, Network, PanelLeftClose, PanelLeftOpen, Radio, Workflow } from 'lucide-react'
import { statuses, type LiveActivity, type NodeStatus, type View, type PipelineBoard } from './pipeline'
import { ActivityRadar } from './ActivityRadar'
import { Status } from './Status'
import type { Connection } from './useBoards'

const connectionText = {
  connected: '已连接',
  reconnecting: '重连中',
  disconnected: '已断开',
}

interface HeaderProps {
  view: View
  onView: (view: View) => void
  projectName?: string
  activity?: LiveActivity | null
  outline: boolean
  toggleOutline: () => void
  boards: PipelineBoard[]
  path: PipelineBoard[]
  onSwitch: (id: string) => void
  connection: Connection
}

export function BoardHeader({ view, onView, projectName, boards, path, onSwitch, connection, activity, outline, toggleOutline }: HeaderProps) {
  const Toggle = outline ? PanelLeftClose : PanelLeftOpen
  const current = path.at(-1)
  const parent = path.at(-2)
  const tree = current?.view_mode === 'tree'
  const ModeIcon = tree ? Workflow : Network
  const crumbs = useRef<HTMLElement>(null)
  const activeTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current?.board_id, boards.length, path.length])

  const counts = { todo: 0, in_progress: 0, blocked: 0, done: 0 }
  const assigned = current?.nodes.filter(node => node.assignee?.trim()).length ?? 0
  current?.nodes.forEach(node => counts[node.status]++)

  return (
    <header className="relative z-10 shrink-0 bg-white">
      <div className="toolbar flex flex-wrap items-center">
        {view === 'graph' && <button className="icon-button" aria-expanded={outline} onClick={toggleOutline}
          aria-controls={outline ? 'outline' : undefined} title={outline ? '收起项目大纲' : '展开项目大纲'}>
          <Toggle size={20} />
        </button>}
        <h1 className="flex items-center gap-2.5">
          <img width="32" height="32" src="/pipeline.svg" alt="" />
          Glasspipe
        </h1>
        {projectName && (
          <div className="project flex min-w-0 items-center gap-2" title={projectName}>
            <Folder size={17} className="shrink-0 text-slate-500" />
            <span className="sr-only">监听项目</span>
            <span className="truncate">{projectName}</span>
          </div>
        )}
        <div className="view-switch" role="group" aria-label="视图切换">
          <button aria-pressed={view === 'explorer'} onClick={() => onView('explorer')}><Columns3 size={15} />结构穿透</button>
          <button aria-pressed={view === 'graph'} onClick={() => onView('graph')}><Network size={15} />拓扑连线</button>
        </div>
        <div className="ml-auto" />
        {activity && <ActivityRadar activity={activity} />}
        <div role="status" className="connection flex items-center gap-2" data-connection={connection}>
          <span className="lamp" />
          <span>WS {connectionText[connection]}</span>
        </div>
      </div>
      {current && (
        <div className="board-line flex items-center">
          <nav className="board-tabs flex min-w-0 overflow-x-auto" aria-label="项目架构画布">
            {boards.map(({ board_id: id, title, nodes }) => {
              const active = path[0].board_id === id
              const Icon = id === 'live' ? Radio : Layers
              return (
                <button key={id} ref={active ? activeTab : null} type="button"
                  title={`${title} (${id}) · ${nodes.length} 个节点`}
                  className="board-tab flex shrink-0 items-center gap-2"
                  aria-current={active ? 'page' : undefined} onClick={() => onSwitch(id)}>
                  <Icon size={17} className={id === 'live' ? 'text-blue-600' : ''} />
                  <span className="truncate font-semibold">{title}</span>
                  {title !== id && <span className="board-id truncate">{id}</span>}
                  <span className="tab-count tabular-nums">{nodes.length}</span>
                </button>
              )
            })}
          </nav>
          {!parent && <span className="mode"><ModeIcon size={14} />{tree ? '行为树' : '架构图'}</span>}
          {current.description && (
            <p className="board-description line-clamp-2" title={current.description}>{current.description}</p>
          )}
          <div className="board-counts flex items-center">
            <div className="takeover-count flex items-center gap-1.5">
              <Bot size={17} />本层接管 <strong>{assigned}</strong>
            </div>
            <ul aria-label="当前画布节点状态" className="counts flex items-center">
              {(Object.keys(statuses) as NodeStatus[]).map(status => (
                <li key={status} className="flex items-center gap-2">
                  <Status status={status} />
                  <strong className="tabular-nums">{counts[status]}</strong>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {parent && view === 'graph' && (
        <div className="trail flex items-center gap-4">
          <button className="back flex shrink-0 items-center gap-1" onClick={() => onSwitch(parent.board_id)}>
            <ArrowLeft size={15} />返回上一层
          </button>
          <nav className="flex min-w-0 items-center overflow-x-auto" ref={crumbs} aria-label="画布路径">
            {path.map((board, index) => (
              <span key={board.board_id} className="flex shrink-0 items-center gap-2">
                {index > 0 && <ChevronRight size={14} className="text-slate-400" />}
                {board === current ? <strong aria-current="page">{board.title}</strong> :
                  <button onClick={() => onSwitch(board.board_id)}>{board.title}</button>}
              </span>
            ))}
          </nav>
          <span className="mode"><ModeIcon size={14} />{tree ? '行为树' : '架构图'}</span>
        </div>
      )}
    </header>
  )
}
