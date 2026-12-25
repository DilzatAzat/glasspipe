import { useEffect, useRef } from 'react'
import { Bot, Folder, Layers, Radio } from 'lucide-react'
import { statuses, type NodeStatus, type PipelineBoard } from './pipeline'
import { Status } from './Status'
import type { Connection } from './useBoards'

const connectionText = {
  connected: '已连接',
  reconnecting: '重连中',
  disconnected: '已断开',
}

interface HeaderProps {
  projectName?: string
  boards: PipelineBoard[]
  current?: PipelineBoard
  onSwitch: (id: string) => void
  connection: Connection
}

export function BoardHeader({ projectName, boards, current, onSwitch, connection }: HeaderProps) {
  const activeTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current?.board_id, boards.length])

  const counts = { todo: 0, in_progress: 0, blocked: 0, done: 0 }
  const assigned = current?.nodes.filter(node => node.assignee?.trim()).length ?? 0
  current?.nodes.forEach(node => counts[node.status]++)

  return (
    <header className="relative z-10 shrink-0 bg-white">
      <div className="toolbar flex flex-wrap items-center">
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
        {current && (
          <div className="takeover-count flex items-center gap-1.5">
            <Bot size={17} />Agent 接管 <strong>{assigned}</strong> 个模块
          </div>
        )}
        {current && (
          <ul aria-label="当前画布模块状态" className="counts flex items-center">
            {(Object.keys(statuses) as NodeStatus[]).map(status => (
              <li key={status} className="flex items-center gap-2">
                <Status status={status} />
                <strong className="tabular-nums">{counts[status]}</strong>
              </li>
            ))}
          </ul>
        )}
        <div role="status" className="connection flex items-center gap-2" data-connection={connection}>
          <span className="lamp" />
          <span>WS {connectionText[connection]}</span>
        </div>
      </div>
      {current && (
        <div className="board-line flex items-center">
          <nav className="board-tabs flex min-w-0 overflow-x-auto" aria-label="项目架构画布">
            {boards.map(({ board_id: id, title, nodes }) => {
              const active = current.board_id === id
              const Icon = id === 'live' ? Radio : Layers
              return (
                <button key={id} ref={active ? activeTab : null} type="button"
                  title={`${title} (${id}) · ${nodes.length} 个模块`}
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
          {current.description && (
            <p className="board-description line-clamp-2" title={current.description}>{current.description}</p>
          )}
        </div>
      )}
    </header>
  )
}
