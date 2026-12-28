import { useEffect, useRef, useState } from 'react'
import {
  CircleHelp,
  Check,
  ChevronDown,
  Ellipsis,
  ExternalLink,
  Inbox,
  PanelLeft,
  Search,
} from 'lucide-react'
import { useProjectList, type BoardActions, type ProjectTarget } from './useBoards'
import { requestHit, type Hierarchy, type Navigate } from './hierarchy'
import { title } from './model'
import type { WorkContext } from './workContext'
import type { ProjectSummary } from './pipeline'
import { projectHref } from './projectRoute'
import { brandIcon } from './host'

export function ProjectLinks({
  projects,
  current,
  pending,
  choose,
}: {
  projects?: ProjectSummary[]
  current?: string
  pending?: boolean
  choose: (id: string) => void
}) {
  return (projects ?? []).map((p) => {
    const id = p.project_id
    const label = p.is_demo ? 'Glasspipe 示例 · 只读' : p.project_name
    return p.online === false ? (
      <button key={id} disabled title={p.project_dir ?? ''}>
        {label} · 目录离线
      </button>
    ) : (
      <a
        key={id}
        href={projectHref(id)}
        title={p.project_dir ?? ''}
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          if (!pending) choose(id)
        }}
      >
        {label}
        {id === current && <Check size={16} />}
      </a>
    )
  })
}

interface Props {
  context: WorkContext
  graph: Hierarchy
  actions: BoardActions
  go: Navigate
  menu: string
  setMenu: (s: string) => void
  list: boolean
  toggle: () => void
}
export function BoardHeader({ context, graph, actions, go, menu, setMenu, list, toggle }: Props) {
  const { project_id, project_name, is_demo, projects, requests, boards } = graph.snapshot
  const host = actions.transport.capabilities
  const registry = useProjectList(menu === 'project' && host.canSwitchProject, actions.transport)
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
      if (
        menu &&
        menu !== 'search' &&
        !header.current?.contains(e.target as Node) &&
        !(e.target as Element).closest('.context')
      )
        setMenu('')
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
  const { reviews, reviewCount } = context
  function inbox() {
    const r = reviews[0]
    const n = r && boards[r.board_id]?.nodes.find((n) => n.id === r.node_id)
    if (reviewCount === 1 && n) go(r.board_id, r.node_id, requestHit(r, n))
    else pop('activity')
  }
  return (
    <header ref={header}>
      <div className="row left">
        <button title="目录" aria-label="目录" onClick={() => pop('index')}>
          <PanelLeft size={18} />
        </button>
        <button className="brand" onClick={() => go(graph.home?.board_id || '')}>
          <img src={brandIcon()} width="31" alt="" />
          <span>Glasspipe</span>
        </button>
        {host.canSwitchProject ? (
          <button className="project" onClick={() => pop('project')}>
            <strong>{is_demo ? '示例 · 只读' : project_name}</strong>
            <ChevronDown size={15} />
          </button>
        ) : (
          <span className="project" title={project_name}>
            <strong>{is_demo ? '示例 · 只读' : project_name}</strong>
          </span>
        )}
      </div>
      <button className="search" aria-label="搜索" onClick={() => pop('search')}>
        <Search size={18} />
        <span>搜功能、粘贴报错原文或输入文件名</span>
        <kbd>⌘ K</kbd>
      </button>
      <div className="row right">
        {actions.connection !== 'connected' && (
          <span className="offline" role="status">
            已断开 · 重连中
          </span>
        )}
        <button
          data-tone={reviewCount ? 'review' : undefined}
          aria-label={`AI 待办${reviewCount ? `，待确认 ${reviewCount}` : ''}`}
          title="AI 待办"
          onClick={inbox}
        >
          <Inbox size={18} />
          {reviewCount > 0 && `待确认 ${reviewCount}`}
        </button>
        {host.canOpenInBrowser && (
          <button
            className="open-browser"
            title="在浏览器打开"
            aria-label="在浏览器打开"
            onClick={() => actions.transport.openInBrowser?.()}
          >
            <ExternalLink size={17} />
          </button>
        )}
        <button aria-label="帮助" onClick={() => pop('help')}>
          <CircleHelp size={18} />
        </button>
        <button aria-label="更多" onClick={() => pop('more')}>
          <Ellipsis size={21} />
        </button>
      </div>
      {menu === 'project' && host.canSwitchProject && (
        <div className="popover projects">
          <h3>切换项目</h3>
          <ProjectLinks
            projects={registry ?? projects}
            current={project_id}
            pending={pending}
            choose={(project_id) => run({ project_id })}
          />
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
      {menu === 'help' && (
        <div className="popover more">
          <h3>地图操作</h3>
          <p>实线表示业务关系，虚线表示部署或旁路。蓝线标出当前路径。</p>
          <p>
            点击卡片进入下一级，＋展开分支，文档图标
            {host.readonly ? '查看详情。提要求请在浏览器打开。' : '查看详情或提要求。'}
          </p>
          <p>⌘ / Ctrl K 搜索，Esc 关闭面板或返回上一层。</p>
        </div>
      )}
      {menu === 'more' && (
        <div className="popover more">
          {!is_demo && !host.readonly && (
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
          <button onClick={() => pop('activity')}>全部 AI 待办与记录</button>
          {host.canOpenInBrowser && (
            <button onClick={() => actions.transport.openInBrowser?.()}>在浏览器打开</button>
          )}
          <p>
            {actions.connection !== 'connected'
              ? 'MCP 连接状态未知'
              : graph.snapshot.mcp_connected
                ? `MCP 已连接 ${graph.snapshot.mcp_clients.join(' / ')}`
                : 'MCP 未连接'}
          </p>
          {error}
        </div>
      )}
      {menu === 'activity' && (
        <div className="popover more">
          <h3>AI 待办与记录</h3>
          {!requests.length && <p>目前没有待办。</p>}
          {[...reviews, ...requests.filter((r) => r.state !== 'review')].map((r) => {
            const n = boards[r.board_id]?.nodes.find((n) => n.id === r.node_id)
            return (
              <button
                key={r.id}
                disabled={!n}
                onClick={() => n && go(r.board_id, r.node_id, requestHit(r, n))}
              >
                {r.id} · {r.node_title}
                {!n && '（模块已移除）'} ·{' '}
                {{ open: '等待领取', claimed: '已领取', review: '待确认', done: '已通过' }[r.state]}
              </button>
            )
          })}
        </div>
      )}
    </header>
  )
}
