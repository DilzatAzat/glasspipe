import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, FolderOpen, PanelLeft, ScanSearch, Search, TriangleAlert, WifiOff } from 'lucide-react'
import { ActivityRadar } from './ActivityRadar'
import type { Hierarchy, Navigate } from './hierarchy'
import type { BoardActions, ProjectTarget } from './useBoards'

interface Props {
  graph: Hierarchy
  actions: BoardActions
  navigate: Navigate
  discover: () => void
  search: () => void
  toggle: () => void
}
export function BoardHeader({ graph, actions, navigate, discover, search, toggle }: Props) {
  const { project_id, project_name, project_dir, is_demo, live_activity, projects } = graph.snapshot
  const [menu, setMenu] = useState('')
  const [dir, setDir] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const header = useRef<HTMLElement>(null)
  const activeBoards = Object.values(graph.snapshot.boards)
  const stale = graph.issues.filter((i) => i.state === 'stale').length
  const missing = graph.issues.length - stale
  const pop = (name: string) => setMenu((old) => (old === name ? '' : name))
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!header.current?.contains(e.target as Node)) setMenu('')
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu('')
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape)
    }
  }, [])
  async function activate(target: ProjectTarget) {
    setPending(true)
    setError('')
    try {
      await actions.switchProject(target)
      setMenu('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法接入该项目')
    } finally {
      setPending(false)
    }
  }
  return (
    <header ref={header} className="toolbar row">
      <button className="icon-button" title="切换项目大纲" aria-label="切换项目大纲" onClick={toggle}>
        <PanelLeft size={18} />
      </button>
      <div className="brand row">
        <img src="/pipeline.svg" alt="" width={27} />
        <span>Glasspipe</span>
      </div>
      <div className="popover-host project-menu">
        <button
          className="project-button row"
          title={project_dir ?? project_name}
          aria-expanded={menu === 'project'}
          onClick={() => pop('project')}
        >
          <FolderOpen size={16} />
          <strong className="truncate">{project_name}</strong>
          {is_demo && <small>示例 · 只读</small>}
          <ChevronDown size={14} />
        </button>
        {menu === 'project' && (
          <div className="popover projects">
            <h3>切换项目</h3>
            {projects.map((project) => {
              const p =
                project.project_id === project_id
                  ? {
                      ...project,
                      stale_count: stale,
                      missing_count: missing,
                      board_count: activeBoards.length,
                      node_count: activeBoards.reduce((sum, b) => sum + b.nodes.length, 0),
                    }
                  : project
              return (
                <button
                  key={p.project_id}
                  disabled={pending}
                  onClick={() => activate({ project_id: p.project_id })}
                >
                  <span className="row">
                    <strong>{p.project_name}</strong>
                    {p.is_demo && '示例 · 只读'}
                    {p.project_id === project_id && <Check size={15} />}
                  </span>
                  <small>
                    {p.board_count} 画布　{p.node_count} 节点 {p.stale_count > 0 && ` · ${p.stale_count} 待核对`}{' '}
                    {p.missing_count > 0 && ` · ${p.missing_count} 定位失效`}
                  </small>
                  <code>{p.project_dir}</code>
                </button>
              )
            })}
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                void activate({ project_dir: dir.trim() })
              }}
            >
              <input placeholder="接入本地项目路径…" value={dir} onChange={(e) => setDir(e.target.value)} />
              <button className="btn primary" disabled={pending || !dir.trim()}>
                接入
              </button>
            </form>
            {error && (
              <p className="danger" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
      <button
        className="search-trigger row"
        aria-label="全局搜索"
        onClick={() => {
          setMenu('')
          search()
        }}
      >
        <Search size={16} />
        <span className="truncate">搜索功能、报错或路径</span>
        <kbd>⌘ K</kbd>
      </button>
      {!is_demo && (
        <button
          className="row scan-trigger"
          aria-label="扫描发现"
          onClick={() => {
            setMenu('')
            discover()
          }}
        >
          <ScanSearch size={16} />
          <span>扫描发现</span>
        </button>
      )}
      {!!graph.issues.length && (
        <div className="popover-host">
          <button className="health row" onClick={() => pop('health')}>
            <TriangleAlert size={15} />
            {[stale && `${stale} 处待核对`, missing && `${missing} 处定位失效`].filter(Boolean).join(' / ')}
          </button>
          {menu === 'health' && (
            <div className="popover issues">
              {graph.issues.map(({ board, node, state }) => (
                <button
                  key={`${board.board_id}:${node.id}`}
                  onClick={() => {
                    setMenu('')
                    navigate(board.board_id, node.id)
                  }}
                >
                  <small>
                    {state === 'missing' ? '定位失效' : '待核对'} · {board.title}
                  </small>
                  <strong>{node.title}</strong>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {live_activity && !is_demo && (
        <ActivityRadar activity={live_activity} open={menu === 'activity'} toggle={() => pop('activity')} />
      )}
      {actions.connection === 'connected' ? (
        <span className="connected" title="实时连接正常" aria-label="实时连接正常" />
      ) : (
        <span className="danger row">
          <WifiOff size={15} />
          {actions.connection === 'reconnecting' ? '重连中' : '已断开'}
        </span>
      )}
    </header>
  )
}
