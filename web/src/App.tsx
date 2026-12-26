import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Map as MapIcon, X } from 'lucide-react'
import { BoardHeader } from './BoardHeader'
import { CodePreview } from './CodePreview'
import { GlobalSearch } from './GlobalSearch'
import { Guide, MapView } from './MapView'
import { NodeInspector } from './NodeInspector'
import { Welcome } from './Welcome'
import { hierarchy, type Navigate } from './hierarchy'
import { title, topology } from './model'
import type { PipelineBoard, PipelineNode, SearchHit, SnapshotPayload } from './pipeline'
import { switchedMessage, useBoards, type BoardActions } from './useBoards'

interface Frame {
  board: string
  via?: string
  open?: string[]
}
interface Selection {
  board?: string
  node?: string
  hit?: SearchHit
  serial: number
}
function Workspace({ snapshot: s, actions }: { snapshot: SnapshotPayload; actions: BoardActions }) {
  const [tick, refresh] = useState(0)
  useEffect(() => {
    if (!s.live_activity) return
    const timer = setInterval(() => refresh((t) => t + 1), 3000)
    return () => clearInterval(timer)
  }, [s.live_activity])
  const graph = useMemo(() => hierarchy(s), [s, tick])
  const [drafts] = useState(() => new Map<string, string>())
  const [stack, setStack] = useState<Frame[]>([]),
    [menu, setMenu] = useState(''),
    [list, toggle] = useState(false)
  const [selection, select] = useState<Selection>({ serial: 0 })
  const current = s.boards[stack.at(-1)?.board || '']
  const board = current || graph.roots[0],
    frames = current ? stack : board ? [{ board: board.board_id }] : []
  const node =
      board?.board_id === selection.board ? board?.nodes.find((n) => n.id === selection.node) : undefined,
    hit = selection.hit
  const inspect = (node?: string, hit?: SearchHit, id = board?.board_id) =>
    select((old) => ({ board: id, node, hit, serial: old.serial + 1 }))
  const close = () => inspect()
  const go: Navigate = (id, nodeId, hit) => {
    const b = s.boards[id]
    setMenu('')
    const trail = graph.trail(b)
    setStack(
      trail.map((item, i) => ({
        board: item.board_id,
        via: i ? graph.ownerOf(trail[i - 1], item)?.id : undefined,
        open: item === b && nodeId ? openTo(item, nodeId) : undefined,
      })),
    )
    inspect(nodeId, hit, id)
  }
  function back(length: number) {
    setStack(frames.slice(0, length))
    close()
  }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setMenu('search')
      }
      if (e.key === 'Escape') {
        if (menu) setMenu('')
        else if (node || hit) close()
        else if (frames.length > 1) back(frames.length - 1)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  function choose(h: SearchHit) {
    setMenu('')
    if (h.board_id && h.node_id) go(h.board_id, h.node_id, h)
    else if (h.anchor) inspect(undefined, h)
  }
  function openTo(b: PipelineBoard, id?: string) {
    const t = topology(b),
      path = id ? t.path(id).slice(0, -1) : [t.decision]
    return [...new Set([...t.roots.map((n) => n.id), ...path])]
  }
  function enter(n: PipelineNode) {
    const child = graph.children.get(n)!,
      existing = frames.findIndex((f) => f.board === child.board_id)
    if (existing >= 0) return back(existing + 1)
    setStack([...frames, { board: child.board_id, via: n.id }])
    close()
  }
  const tree = board?.view_mode === 'tree',
    t = board && topology(board)
  const project =
    board?.title.replace(/\s*[（(]v?\d+(?:\.\d+)*[）)]$/, '').replace(/\s*(系统)?架构(图)?$/, '') ||
    s.project_name
  const crumbs = frames.flatMap((f, i) => {
    const parent = s.boards[frames[i - 1]?.board],
      via = parent?.nodes.find((n) => n.id === f.via)
    if (!i) return [{ text: '项目地图', level: 1 }]
    const result = [{ text: via ? title(via) : s.boards[f.board]?.title, level: i + 1 }]
    if (parent?.view_mode === 'tree' && via) {
      const entry = topology(parent).entry
      if (entry && title(entry) === '首页' && via !== entry) result.unshift({ text: title(entry), level: i })
    }
    return result
  })
  const [line, jump] = useState<number>()
  return (
    <>
      <BoardHeader
        {...{ graph, actions, go, menu, setMenu, list }}
        toggle={() => {
          if (list && node && tree)
            setStack([...frames.slice(0, -1), { ...frames.at(-1)!, open: openTo(board, node.id) }])
          toggle(!list)
        }}
      />
      <div className="workspace">
        {!board ? (
          s.is_demo ? (
            <main>示例 · 只读</main>
          ) : (
            <Welcome snapshot={s} />
          )
        ) : (
          <main key={board.board_id} className={tree ? 'tree' : 'system'}>
            {(tree || frames.length > 1) && (
              <nav className="crumbs">
                <ArrowLeft size={16} />
                {crumbs.map(({ text, level }, i) => (
                  <button key={i} onClick={() => back(level)}>
                    {text}
                  </button>
                ))}
              </nav>
            )}
            <h1>{tree ? `${t.action}后，会发生什么？` : `${project} 是怎么工作的？`}</h1>
            {!tree && (
              <p className="intro">
                {t.entry && t.edges.length ? `从${title(t.entry)}出发，沿箭头看各模块如何配合。` : ''}
                点开模块，查看内部流程或提要求。
              </p>
            )}
            <MapView
              {...{ board, graph, list, enter }}
              selected={node?.id}
              details={(n) => inspect(n.id)}
              open={frames.at(-1)?.open ?? openTo(board)}
              setOpen={(open) => {
                close()
                setStack([...frames.slice(0, -1), { ...frames.at(-1)!, open }])
              }}
            />
            {!tree && <Guide {...{ graph, board, go }} />}
          </main>
        )}
        {node ? (
          <NodeInspector
            key={JSON.stringify([selection.serial, node.id, node.error_cases, node.planned])}
            {...{ board, node, hit, actions, close, drafts }}
            snapshot={s}
          />
        ) : (
          !selection.node &&
          hit?.anchor && (
            <aside className="drawer">
              <button className="close" onClick={close}>
                <X />
              </button>
              <h3>{hit.snippet}</h3>
              <CodePreview
                key={`${selection.serial}:${line}`}
                target={hit.anchor}
                explicitLine={line ?? (hit.kind === 'discovered_entry' ? hit.anchor.line : undefined)}
                onLine={jump}
                projectRequest={actions.projectRequest}
              />
            </aside>
          )
        )}
      </div>
      <footer>
        <MapIcon size={16} />
        {tree
          ? '高亮的是你选中的路径，不是线上运行记录。　 Esc 返回上一步'
          : board
            ? '实线表示业务关系，虚线表示部署或旁路。加号后的数字是展开后可看的直接选项数。'
            : '项目地图保存在本机。'}
        {actions.connection !== 'connected' && <strong>连接中断，正在重连…</strong>}
      </footer>
      {menu === 'search' && (
        <GlobalSearch
          graph={graph}
          projectRequest={actions.projectRequest}
          close={() => setMenu('')}
          choose={(h) => {
            jump(undefined)
            choose(h)
          }}
        />
      )}
    </>
  )
}
export function App() {
  const actions = useBoards(),
    s = actions.snapshot
  return (
    <>
      {actions.projectChanged && (
        <button className="toast" onClick={actions.dismissChange}>
          {switchedMessage}
          <X />
        </button>
      )}
      {s ? (
        <Workspace key={s.project_id} snapshot={s} actions={actions} />
      ) : (
        <div className="loading">{actions.failed ? '无法连接项目服务，正在重试…' : '正在打开项目地图…'}</div>
      )}
    </>
  )
}
