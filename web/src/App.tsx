import { useEffect, useMemo, useState } from 'react'
import { Activity, ArrowLeft, ArrowRight, Boxes, Map as MapIcon, Play, Route, X } from 'lucide-react'
import { BoardHeader } from './BoardHeader'
import { CodePreview, CopyButton } from './CodePreview'
import { GlobalSearch } from './GlobalSearch'
import { HarnessView } from './HarnessView'
import { Guide, MapView } from './MapView'
import { NodeInspector } from './NodeInspector'
import { Welcome } from './Welcome'
import { hierarchy, type Navigate } from './hierarchy'
import { title, topology } from './model'
import {
  BOARD_DIMENSIONS,
  type BoardDimension,
  type TouchedModule,
  type MacroPhase,
  type PipelineBoard,
  type PipelineNode,
  type SearchHit,
  type SnapshotPayload,
} from './pipeline'
import { boardRunOverlay, sortRuns, macroRun, linked, focusPhase, moduleKey, type WorkRun } from './runs'
import { switchedMessage, useBoards, type BoardActions } from './useBoards'

const dimensions = {
  journey: {
    name: '用户全流程',
    icon: Route,
    prompt: '从用户入口到每个操作的成功和失败结果，标出状态变化和幕后的代码步骤',
  },
  architecture: {
    name: '系统架构',
    icon: Boxes,
    prompt: '从入口到核心服务和数据存储，标清模块之间的调用关系',
  },
}

function MissingMap({ dimension, project }: { dimension: BoardDimension; project: string }) {
  const { name, icon: Icon, prompt } = dimensions[dimension]
  const instruction = `用 Glasspipe 为「${project}」补画${name}，${prompt}，保留已有地图。`
  return (
    <section className="missing-map">
      <Icon size={28} />
      <h1>还没有{name}图</h1>
      <p>在项目的 AI 对话里发送这句话：</p>
      <blockquote>{instruction}</blockquote>
      <CopyButton text={instruction} label="复制给 AI" />
    </section>
  )
}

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
  intervene?: boolean
  phaseId?: string
}
type WorkspaceView = BoardDimension | 'runs'

function LiveWork({
  run,
  phase,
  modules,
  open,
  jump,
}: {
  run: WorkRun
  phase?: MacroPhase
  modules: TouchedModule[]
  open: () => void
  jump: (m: TouchedModule) => void
}) {
  const doing = {
    explore: '正在调研',
    implement: '正在改造',
    verify: '正在验证',
    review: '正在复核',
    execute: '正在处理',
    other: '正在处理',
  }
  let verb = run.status === 'error' ? '最近出错' : '最近处理过'
  if (run.status === 'running') {
    verb = '本次涉及'
    if (phase) {
      if (phase.status === 'running') verb = doing[phase.kind]
      if (phase.status === 'error') verb = '遇到问题'
      if (phase.status === 'retry') verb = '正在重试'
    }
  }
  return (
    <section className="live-work" aria-label="近期工作">
      <span className={`run-dot ${run.status}`} />
      <strong>
        {run.harness} {verb}
      </strong>
      <div className="live-modules">
        {modules.map((m) => (
          <button key={moduleKey(m)} onClick={() => jump(m)}>
            {m.title}
          </button>
        ))}
      </div>
      <button className="live-open" onClick={open}>
        切到工作白盒 <ArrowRight size={15} />
      </button>
    </section>
  )
}

function Workspace({ snapshot: s, actions }: { snapshot: SnapshotPayload; actions: BoardActions }) {
  const [tick, refresh] = useState(0)
  const runs = useMemo(() => sortRuns(s.runs).map((run) => macroRun(run, s.boards)), [s.runs, s.boards])
  const liveRun = runs.find(
    (r) =>
      (r.status === 'running' || Date.now() - Date.parse(r.updated_at) < 90000) &&
      r.touched_modules.some((m) => linked(s.boards, m)),
  )
  const livePhase = liveRun && focusPhase(liveRun.phases)
  const activeModules = livePhase?.modules.filter((m) => linked(s.boards, m))
  const liveModules = activeModules?.length
    ? activeModules
    : (liveRun?.touched_modules.filter((m) => linked(s.boards, m)) ?? [])
  const hasRunningRun = runs.some((r) => r.status === 'running')
  useEffect(() => {
    if (!s.live_activity && !hasRunningRun && !liveRun) return
    const timer = setInterval(() => refresh((t) => t + 1), 3000)
    return () => clearInterval(timer)
  }, [s.live_activity, hasRunningRun, liveRun])
  const graph = useMemo(() => hierarchy(s), [s, tick])
  const [drafts] = useState(() => new Map<string, string>())
  const [stack, setStack] = useState<Frame[]>([]),
    [menu, setMenu] = useState(''),
    [list, toggle] = useState(false)
  const [selection, select] = useState<Selection>({ serial: 0 })
  const [requested, setRequested] = useState<WorkspaceView>()
  const [selectedRunId, setSelectedRunId] = useState<string>()
  const [overlayRunId, setOverlayRunId] = useState<string>()
  const overlayRun = overlayRunId ? runs.find((r) => r.id === overlayRunId) : undefined
  const overlayBoards = [
    ...new Set(overlayRun?.touched_modules.filter((m) => linked(s.boards, m)).map((m) => m.board_id)),
  ]
  const isRunsView = requested === 'runs'
  const current =
    stack.length && stack.every((f) => s.boards[f.board]) ? s.boards[stack.at(-1)!.board] : undefined
  const root = current ? s.boards[stack[0].board] : undefined
  const dimension: BoardDimension = root
    ? graph.isJourney(root)
      ? 'journey'
      : 'architecture'
    : requested && requested !== 'runs'
      ? requested
      : graph.journeyRoot || !graph.archRoot
        ? 'journey'
        : 'architecture'
  const activeTab: WorkspaceView = isRunsView ? 'runs' : dimension
  const journey = dimension === 'journey'
  const board = isRunsView ? undefined : (current ?? (journey ? graph.journeyRoot : graph.archRoot)),
    frames = current ? stack : board ? [{ board: board.board_id }] : []
  const node =
      !isRunsView && board?.board_id === selection.board
        ? board?.nodes.find((n) => n.id === selection.node)
        : undefined,
    hit = !isRunsView ? selection.hit : undefined
  const inspect = (node?: string, hit?: SearchHit, id = board?.board_id) =>
    select((old) => ({ board: id, node, hit, serial: old.serial + 1 }))
  const close = () => inspect()
  function switchTo(next: WorkspaceView) {
    setRequested(next)
    if (next !== 'runs') setStack([])
    else if (overlayRun) setSelectedRunId(overlayRun.id)
    setMenu('')
    close()
  }
  function openToRun(b: PipelineBoard, run: WorkRun, focusNodeId?: string) {
    const t = topology(b)
    const ids = new Set<string>(t.roots.map((n) => n.id))
    for (const sp of run.touched_modules) {
      if (sp.board_id === b.board_id && sp.node_id && t.nodes.has(sp.node_id)) {
        for (const id of t.path(sp.node_id).slice(0, -1)) ids.add(id)
      }
    }
    if (focusNodeId && t.nodes.has(focusNodeId)) {
      for (const id of t.path(focusNodeId).slice(0, -1)) ids.add(id)
    } else if (ids.size === t.roots.length && b !== graph.journeyRoot && t.decision) {
      ids.add(t.decision)
    }
    return [...ids]
  }
  const go: Navigate = (id, nodeId, hit) => {
    const b = s.boards[id]
    setMenu('')
    const trail = graph.trail(b)
    setRequested(undefined)
    setStack(
      trail.map((item, i) => ({
        board: item.board_id,
        via: i ? graph.ownerOf(trail[i - 1], item)?.id : undefined,
        open: item === b && nodeId ? openTo(item, nodeId) : undefined,
      })),
    )
    inspect(nodeId, hit, id)
  }
  function highlightRun(run: WorkRun, boardId: string, nodeId?: string, intervene = false, phaseId?: string) {
    const b = s.boards[boardId]
    if (!b || (nodeId && !b.nodes.some((n) => n.id === nodeId))) return
    toggle(false)
    setOverlayRunId(run.id)
    setSelectedRunId(run.id)
    setMenu('')
    const trail = graph.trail(b)
    setRequested(undefined)
    setStack(
      trail.map((item, i) => ({
        board: item.board_id,
        via: i ? graph.ownerOf(trail[i - 1], item)?.id : undefined,
        open: item === b ? openToRun(item, run, nodeId) : undefined,
      })),
    )
    select((old) => ({
      board: boardId,
      node: nodeId,
      serial: old.serial + 1,
      intervene: intervene && !s.is_demo,
      phaseId,
    }))
  }
  function openRunTimeline(runId: string) {
    setSelectedRunId(runId)
    setRequested('runs')
    setMenu('')
    close()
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
        else if (!isRunsView && overlayRun) setOverlayRunId(undefined)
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
      path = id ? t.path(id).slice(0, -1) : b === graph.journeyRoot ? [] : [t.decision]
    return [...new Set([...t.roots.map((n) => n.id), ...path])]
  }
  function enter(n: PipelineNode) {
    const child = graph.children.get(n)!,
      existing = frames.findIndex((f) => f.board === child.board_id)
    if (existing >= 0) return back(existing + 1)
    if (graph.roots.includes(child)) return go(child.board_id)
    setStack([...frames, { board: child.board_id, via: n.id }])
    close()
  }
  const tree = board?.view_mode === 'tree',
    t = board && topology(board)
  const runOverlay = useMemo(() => boardRunOverlay(board, overlayRun), [board, overlayRun])
  const journeyHome = journey && frames.length === 1
  const crumbs = frames.flatMap((f, i) => {
    const parent = s.boards[frames[i - 1]?.board],
      via = parent?.nodes.find((n) => n.id === f.via)
    if (!i) return [{ text: dimensions[dimension].name, level: 1 }]
    const result = [{ text: via ? title(via) : s.boards[f.board]?.title, level: i + 1 }]
    if (parent?.view_mode === 'tree' && via) {
      const entry = topology(parent).entry
      if (entry && title(entry) === '首页' && via !== entry) result.unshift({ text: title(entry), level: i })
    }
    return result
  })
  const [line, jump] = useState<number>()
  const dimensionSwitcher = (
    <div className="map-nav">
      <div role="group" aria-label="视图维度" className="dimensions">
        {BOARD_DIMENSIONS.map((d) => {
          const { icon: Icon, name } = dimensions[d]
          return (
            <button key={d} aria-pressed={activeTab === d} onClick={() => switchTo(d)}>
              <Icon size={16} />
              {name}
            </button>
          )
        })}
        <button aria-pressed={activeTab === 'runs'} onClick={() => switchTo('runs')}>
          <Activity size={16} />
          工作白盒
          {hasRunningRun && <span className="run-dot running" aria-label="有运行中任务" />}
          {runs.length > 0 && <span className="tab-count">{runs.length}</span>}
        </button>
      </div>
      {!isRunsView && frames.length > 1 && (
        <nav className="crumbs">
          <ArrowLeft size={16} />
          {crumbs.map(({ text, level }, i) => (
            <button key={i} onClick={() => back(level)}>
              {text}
            </button>
          ))}
        </nav>
      )}
    </div>
  )
  return (
    <>
      <BoardHeader
        {...{ graph, actions, go, menu, setMenu, list }}
        toggle={() => {
          if (list && node && tree && board)
            setStack([...frames.slice(0, -1), { ...frames.at(-1)!, open: openTo(board, node.id) }])
          toggle(!list)
        }}
      />
      <div className="workspace">
        {isRunsView ? (
          <main className="harness-main">
            {dimensionSwitcher}
            <HarnessView
              runs={runs}
              snapshot={s}
              actions={actions}
              selectedRunId={selectedRunId}
              onSelectRun={setSelectedRunId}
              onHighlightRun={highlightRun}
            />
          </main>
        ) : !graph.home ? (
          <div className="welcome-wrap">
            {dimensionSwitcher}
            {s.is_demo ? <main className="empty">示例 · 只读</main> : <Welcome snapshot={s} />}
          </div>
        ) : (
          <main className={`${tree ? 'tree' : 'system'} ${journey ? 'journey' : ''}`}>
            {dimensionSwitcher}
            {!overlayRun && liveRun && (
              <LiveWork
                run={liveRun}
                phase={activeModules?.length ? livePhase : undefined}
                modules={liveModules}
                open={() => openRunTimeline(liveRun.id)}
                jump={(m) => highlightRun(liveRun, m.board_id, m.node_id, true, livePhase?.id)}
              />
            )}
            {overlayRun && (
              <div className="replay-bar" role="status">
                <div className="replay-info">
                  {overlayRun.status === 'running' ? (
                    <span className="run-dot running" aria-hidden="true" />
                  ) : (
                    <Play size={14} className="replay-play" aria-hidden="true" />
                  )}
                  <span className="replay-label">工作回放</span>
                  <strong>{overlayRun.harness}</strong>
                  <span className="replay-meta">当前图涉及 {runOverlay.size} 个模块</span>
                  {overlayBoards.length > 1 && (
                    <select
                      aria-label="查看其他受影响的画布"
                      value={board?.board_id ?? ''}
                      onChange={(e) => highlightRun(overlayRun, e.target.value)}
                    >
                      {!overlayBoards.includes(board?.board_id ?? '') && (
                        <option value="" disabled>
                          切换画布
                        </option>
                      )}
                      {overlayBoards.map((id) => (
                        <option key={id} value={id}>
                          {s.boards[id].title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="replay-actions">
                  <button type="button" className="btn" onClick={() => openRunTimeline(overlayRun.id)}>
                    回到工作白盒
                  </button>
                  <button type="button" className="btn" onClick={() => setOverlayRunId(undefined)}>
                    退出回放
                  </button>
                </div>
              </div>
            )}
            {!board || !t ? (
              <MissingMap dimension={dimension} project={s.project_name} />
            ) : (
              <>
                <h1>
                  {journeyHome
                    ? `${s.project_name} 怎么用？从入口到结果的全部流程`
                    : tree
                      ? `${t.action}后，会发生什么？`
                      : `${s.project_name} 是怎么工作的？`}
                </h1>
                {!tree && (
                  <p className="intro">
                    {t.entry && t.edges.length ? `从${title(t.entry)}出发，沿箭头看各模块如何配合。` : ''}
                    点开模块，查看内部流程或提要求。
                  </p>
                )}
                <MapView
                  key={board.board_id}
                  {...{ board, graph, list, enter, journey, runOverlay }}
                  selected={node?.id}
                  details={(n) => inspect(n.id)}
                  open={frames.at(-1)?.open ?? openTo(board)}
                  setOpen={(open) => {
                    close()
                    setStack([...frames.slice(0, -1), { ...frames.at(-1)!, open }])
                  }}
                />
                {(!tree || journeyHome) && <Guide {...{ graph, board, go }} />}
              </>
            )}
          </main>
        )}
        {node && board ? (
          <NodeInspector
            key={JSON.stringify([selection.serial, node.id, node.error_cases, node.planned])}
            {...{ board, node, hit, actions, close, drafts, overlayRun }}
            runs={runs}
            intervene={selection.intervene}
            phaseId={selection.phaseId}
            onOpenRun={openRunTimeline}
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
        {isRunsView
          ? '选择工作阶段，再从涉及的模块向 AI 提出修改要求。'
          : overlayRun
            ? `正在查看 ${overlayRun.harness} 涉及的模块。　${frames.length > 1 ? 'Esc 返回上一步' : 'Esc 退出回放'}`
            : tree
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
