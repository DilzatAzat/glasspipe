import { useEffect, useRef, useState } from 'react'
import { Activity, Check, ChevronDown, Ellipsis, History, PanelLeft, Search } from 'lucide-react'
import type { BoardActions, ProjectTarget } from './useBoards'
import { requestHit, type Hierarchy, type Navigate } from './hierarchy'
import { title } from './model'

interface Props {
  graph: Hierarchy
  actions: BoardActions
  go: Navigate
  menu: string
  setMenu: (s: string) => void
  list: boolean
  toggle: () => void
}
export function BoardHeader({ graph, actions, go, menu, setMenu, list, toggle }: Props) {
  const { project_id, project_name, is_demo, projects, requests, boards } = graph.snapshot
  const [dir, setDir] = useState(''),
    [error, fail] = useState(''),
    [pending, busy] = useState(false)
  const header = useRef<HTMLElement>(null)
  const pop = (s: string) => {
    fail('')
    setMenu(menu === s ? '' : s)
  }
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (menu && menu !== 'search' && !header.current?.contains(e.target as Node)) setMenu('')
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [menu, setMenu])
  async function run(target?: ProjectTarget) {
    busy(true)
    fail('')
    try {
      if (target) await actions.switchProject(target)
      else await actions.rescanProject()
      setMenu('')
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作失败')
    } finally {
      busy(false)
    }
  }
  const reviews = requests.filter((r) => r.state === 'review').length,
    claimed = requests.filter((r) => r.state === 'claimed').length
  const event = graph.edits[0]?.event
  const seconds = event ? Math.max(0, Math.floor((Date.now() - Date.parse(event.timestamp)) / 1000)) : 0
  const summary = reviews
    ? `${reviews} 处改动待确认`
    : event
      ? `${event.agent} · ${seconds} 秒前编辑关联文件`
      : claimed
        ? `${claimed} 处正在处理`
        : ''
  return (
    <header ref={header}>
      <div className="row left">
        <button title="目录" aria-label="目录" onClick={() => pop('index')}>
          <PanelLeft size={18} />
        </button>
        <button className="brand" onClick={() => go(graph.roots[0]?.board_id || '')}>
          <img src="/pipeline.svg" width="31" alt="" />
          <span>Glasspipe</span>
        </button>
        <button className="project" onClick={() => pop('project')}>
          <strong>{is_demo ? '示例 · 只读' : project_name}</strong>
          <ChevronDown size={15} />
        </button>
      </div>
      <button className="search" aria-label="搜索" onClick={() => pop('search')}>
        <Search size={18} />
        <span>搜功能、粘贴报错原文或输入文件名</span>
        <kbd>⌘ K</kbd>
      </button>
      <div className="row right">
        <button className={summary ? 'pulse' : ''} aria-label="最近改动" onClick={() => pop('activity')}>
          {summary ? <Activity size={18} /> : <History size={17} />}
          <span>{summary || '最近改动'}</span>
        </button>
        <button aria-label="更多" onClick={() => pop('more')}>
          <Ellipsis size={21} />
        </button>
      </div>
      {menu === 'project' && (
        <div className="popover projects">
          <h3>切换项目</h3>
          {projects.map((p) => (
            <button
              key={p.project_id}
              disabled={pending}
              title={p.project_dir || ''}
              onClick={() => run({ project_id: p.project_id })}
            >
              {p.is_demo ? 'Glasspipe 示例 · 只读' : p.project_name}
              {p.project_id === project_id && <Check size={16} />}
            </button>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (dir.trim()) run({ project_dir: dir.trim() })
            }}
          >
            <input placeholder="连接本地项目目录…" value={dir} onChange={(e) => setDir(e.target.value)} />
            <button disabled={pending || !dir.trim()}>接入</button>
          </form>
          {error}
        </div>
      )}
      {menu === 'index' && (
        <nav className="popover index">
          <h3>项目目录</h3>
          {Object.values(boards).map((b) => (
            <div key={b.board_id}>
              <button onClick={() => go(b.board_id)}>{b.title}</button>
              <details>
                <summary>{b.nodes.length} 个步骤</summary>
                {b.nodes.map((n) => (
                  <button key={n.id} onClick={() => go(b.board_id, n.id)}>
                    {title(n)}
                  </button>
                ))}
              </details>
            </div>
          ))}
        </nav>
      )}
      {menu === 'more' && (
        <div className="popover more">
          {!is_demo && (
            <button disabled={pending} onClick={() => run()}>
              {pending ? '正在读取…' : '重新扫描代码线索'}
            </button>
          )}
          <button
            onClick={() => {
              toggle()
              setMenu('')
            }}
          >
            {list ? '返回图形地图' : '切换无障碍文字列表'}
          </button>
          <p>{actions.connection === 'connected' ? '实时连接正常' : '连接中断，正在重连…'}</p>
          <p>
            {graph.snapshot.mcp_connected
              ? `MCP 已连接 ${graph.snapshot.mcp_clients.join(' / ')}`
              : 'MCP 未连接'}
          </p>
          {error}
        </div>
      )}
      {menu === 'activity' && (
        <div className="popover more">
          <h3>AI 待办与最近编辑</h3>
          {!requests.length && !event && <p>目前没有待办或近期编辑。</p>}
          {requests.map((r) => {
            const n = boards[r.board_id]?.nodes.find((n) => n.id === r.node_id)
            return (
              <button
                key={r.id}
                disabled={!n}
                onClick={() => n && go(r.board_id, r.node_id, requestHit(r, n))}
              >
                {r.id} · {r.node_title} ·{' '}
                {{ open: '等待领取', claimed: '已领取', review: '待确认', done: '已通过' }[r.state]}
              </button>
            )
          })}
          {graph.edits.map(({ event, board, node }) => (
            <button key={`${board.board_id}:${node.id}`} onClick={() => go(board.board_id, node.id)}>
              {event.agent} 编辑关联文件 · {title(node)}
            </button>
          ))}
        </div>
      )}
    </header>
  )
}
