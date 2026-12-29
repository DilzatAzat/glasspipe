import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, ExternalLink, X } from 'lucide-react'
import { BoardHeader, ProjectLinks } from './BoardHeader'
import { CodePreview, CopyButton } from './CodePreview'
import { GlobalSearch } from './GlobalSearch'
import { HarnessView, type WorkMemory } from './HarnessView'
import { MapView, type MapMemory } from './MapView'
import { NodeInspector } from './NodeInspector'
import { Welcome } from './Welcome'
import type { Navigate } from './hierarchy'
import { title, topology } from './model'
import type {
  BoardDimension,
  PipelineBoard,
  PipelineNode,
  ProjectSummary,
  SearchHit,
  SnapshotPayload,
} from './pipeline'
import { boardRunOverlay, sortRuns, macroRun, resolvePhase, type PhaseChoice } from './runs'
import { projectPrompt } from './projectPrompt'
import { parseProjectRoute, pushProjectUrl, replaceProjectUrl, subscribeProjectRoute } from './projectRoute'
import { useBoards, useProjectList, type BoardActions } from './useBoards'
import { WorkspaceBar, dimensions, type View } from './WorkspaceBar'
import { defaultTransport, type IdeHostState, type Transport } from './transport'
import { HostContext } from './host'
import { useWorkspaceContext, type Highlight } from './workContext'
import './index.css'
function MissingMap({ dimension, project }: { dimension: BoardDimension; project: SnapshotPayload }) {
  const { name, icon: Icon, prompt } = dimensions[dimension]
  const instruction = `用 Glasspipe 为「${project.project_name}」补画${name}，${prompt}，保留已有地图。`
  return (
    <section className="missing-map">
      <Icon size={28} />
      <h1>还没有{name}图</h1>
      <p>在项目的 AI 对话里发送这句话：</p>
      <blockquote>{instruction}</blockquote>
      <CopyButton text={`${projectPrompt(project)}\n${instruction}`} label="复制给 AI" />
    </section>
  )
}

interface Frame {
  board: string
  via?: string
  open?: string[]
}
interface Selection {
  node?: string
  hit?: SearchHit
  intervene?: boolean
  phase?: PhaseChoice
  serial: number
}
interface Replay {
  runId: string
  frames: Frame[]
  locations: Map<string, MapMemory>
}
type InitialTarget = Extract<IdeHostState, { status: 'ready' }>['initialTarget']
/**
 * Where the host's first target lands: the named board, or (without board_id) the current
 * view's root board. A node is opened only if that board has it; no other board is guessed.
 */
export function initialFocus(
  boards: SnapshotPayload['boards'],
  root: PipelineBoard | undefined,
  target: InitialTarget,
): { board: string; node?: string } | undefined {
  if (!target || target.view === 'runs') return
  const b = target.board_id ? boards[target.board_id] : root
  if (!b) return
  const node = target.node_id && b.nodes.some((n) => n.id === target.node_id) ? target.node_id : undefined
  if (!target.board_id && !node) return
  return { board: b.board_id, node }
}
function Workspace({
  snapshot: s,
  actions,
  initialTarget,
}: {
  snapshot: SnapshotPayload
  actions: BoardActions
  initialTarget?: InitialTarget
}) {
  const runs = useMemo(() => sortRuns(s.runs).map((r) => macroRun(r, s.boards)), [s.runs, s.boards])

  const [stacks, setStacks] = useState<Record<BoardDimension, Frame[]>>({ journey: [], architecture: [] })
  const [replay, setReplay] = useState<Replay>()
  const overlayRun = runs.find((r) => r.id === replay?.runId)
  const { graph, context } = useWorkspaceContext(s, runs, overlayRun, actions.connection)
  const [view, setView] = useState<View>(() =>
    initialTarget?.view
      ? initialTarget.view
      : graph.journeyRoot || !graph.archRoot
        ? 'journey'
        : 'architecture',
  )
  const [work] = useState<WorkMemory>(() => ({ phases: new Map(), positions: new Map() }))
  const [mapLocations] = useState(() => new Map<string, MapMemory>())
  const [drafts] = useState(() => new Map<string, string>())
  const [menu, setMenu] = useState(''),
    [list, toggle] = useState(false),
    [notice, tell] = useState('')
  const [selection, select] = useState<Selection>({ serial: 0 })
  const [line, jump] = useState<number>()
  const dimension = view === 'architecture' ? 'architecture' : 'journey'
  const journey = dimension === 'journey'
  const root = journey ? graph.journeyRoot : graph.archRoot
  const stack = replay?.frames ?? stacks[dimension]
  const frames =
    stack.length && stack.every((f) => s.boards[f.board]) ? stack : root ? [{ board: root.board_id }] : []
  const frame = frames.at(-1),
    board = view !== 'runs' && frame ? s.boards[frame.board] : undefined
  const tree = board?.view_mode === 'tree'
  const t = useMemo(() => board && topology(board), [board])
  const open = useMemo(
    () =>
      frame?.open ??
      (t
        ? [
            ...new Set([
              ...t.roots.map((n) => n.id),
              ...(board === graph.journeyRoot || !t.decision ? [] : [t.decision]),
            ]),
          ]
        : []),
    [frame?.open, t, board, graph.journeyRoot],
  )
  const locationKey = JSON.stringify([dimension, replay?.runId, frame?.board, list])
  const locations = replay?.locations ?? mapLocations
  if (!locations.has(locationKey)) locations.set(locationKey, {})
  const memory = locations.get(locationKey)!
  const runOverlay = useMemo(
    () => boardRunOverlay(board, overlayRun, actions.connection === 'connected'),
    [board, overlayRun, actions.connection],
  )
  const node = board?.nodes.find((n) => n.id === selection.node),
    hit = selection.hit
  const origin = useRef<HTMLElement | null>(null)
  const menuOrigin = useRef<HTMLElement | null>(null)
  function restore(target: HTMLElement | null, id?: string) {
    requestAnimationFrame(() => {
      const slot = Array.from(document.querySelectorAll<HTMLElement>('.slot')).find(
        (el) => el.dataset.id === id,
      )
      const el = target?.isConnected
        ? target
        : (slot?.querySelector<HTMLElement>('button') ??
          document.querySelector<HTMLElement>('.dimensions [aria-pressed=true]'))
      el?.focus({ preventScroll: true })
    })
  }
  function changeMenu(next: string) {
    if (next && !menu) menuOrigin.current = document.activeElement as HTMLElement
    if (!next && menu && (menu === 'search' || document.activeElement?.closest('.popover')))
      restore(menuOrigin.current)
    setMenu(next)
  }
  function inspect(next: Omit<Selection, 'serial'> = {}) {
    if (next.node || next.hit)
      origin.current = menu ? menuOrigin.current : (document.activeElement as HTMLElement)
    jump(undefined)
    select((old) => ({ ...next, serial: old.serial + 1 }))
  }
  function close() {
    restore(origin.current, node?.id)
    inspect()
  }
  function switchTo(next: View) {
    if (next === 'runs' && overlayRun) work.runId = overlayRun.id
    setView(next)
    setMenu('')
    setReplay(undefined)
    inspect()
  }
  function setStack(next: Frame[]) {
    if (replay) setReplay({ ...replay, frames: next })
    else setStacks({ ...stacks, [dimension]: next })
  }
  function back(level: number) {
    const via = frames[level]?.via
    if (replay) {
      setStacks({ ...stacks, [dimension]: frames.slice(0, level) })
      setReplay(undefined)
      inspect()
      restore(null, via)
      return
    }
    setStack(frames.slice(0, level))
    inspect()
    restore(null, via)
  }
  function enter(n: PipelineNode) {
    const child = graph.children.get(n)!
    const index = frames.findIndex((f) => f.board === child.board_id)
    if (index >= 0) return back(index + 1)
    if (graph.roots.includes(child) || replay) return go(child.board_id)
    setStack([...frames, { board: child.board_id, via: n.id }])
    inspect()
    restore(null, topology(child).entry?.id)
  }
  function route(b: PipelineBoard, ids: string[], preferred?: PipelineBoard) {
    const trail = graph.trail(b, preferred)
    const dim = graph.isJourney(trail[0]) ? 'journey' : 'architecture'
    const target = topology(b),
      expanded = new Set(target.roots.map((n) => n.id))
    for (const id of ids) for (const parent of target.path(id).slice(0, -1)) expanded.add(parent)
    const path = trail.map((item, i) => ({
      board: item.board_id,
      via: i ? graph.ownerOf(trail[i - 1], item)?.id : undefined,
      open: item === b && ids.length ? [...expanded] : undefined,
    }))
    setView(dim)
    setMenu('')
    return { dim, path }
  }
  const go: Navigate = (id, nodeId, hit) => {
    const b = s.boards[id]
    if (!b) return
    const { dim, path } = route(b, nodeId ? [nodeId] : [])
    setReplay(undefined)
    if (nodeId && board === b && !replay) {
      setView(dimension)
      setStacks({
        ...stacks,
        [dimension]: [
          ...frames.slice(0, -1),
          { ...frame!, open: [...new Set([...open, ...path.at(-1)!.open!])] },
        ],
      })
    } else setStacks({ ...stacks, [dim]: path })
    inspect({ node: nodeId, hit })
  }
  const highlight: Highlight = (run, id, nodeId, intervene, phase) => {
    const b = s.boards[id]
    if (!b || (nodeId && !b.nodes.some((n) => n.id === nodeId))) return
    const ids = run.touched_modules.filter((m) => m.board_id === id).map((m) => m.node_id)
    if (nodeId) ids.push(nodeId)
    const module = run.touched_modules.find((m) => m.board_id === id && (!nodeId || m.node_id === nodeId))
    const { path } = route(b, ids, module?.dimension === 'journey' ? graph.journeyRoot : graph.archRoot)
    work.runId = run.id
    setReplay({
      runId: run.id,
      frames: path,
      locations: replay?.runId === run.id ? replay.locations : new Map(),
    })
    inspect({ node: nodeId, intervene: intervene && !s.is_demo, phase })
  }
  function timeline(id: string) {
    switchTo('runs')
    work.runId = id
  }
  function exit() {
    setReplay(undefined)
    inspect()
    restore(null)
  }
  // The host's first target (MCP Apps tool arguments) is applied once, after the first render.
  const targeted = useRef(false)
  useEffect(() => {
    if (targeted.current) return
    targeted.current = true
    const focus = initialFocus(s.boards, root, initialTarget)
    if (focus) go(focus.board, focus.node)
  }, [])
  useEffect(() => {
    if (replay && !overlayRun) {
      exit()
      tell('这次工作已移除，已退出回放。')
    } else if (selection.node && !node) {
      inspect()
      tell('该模块已移除。')
    }
  }, [replay, overlayRun, selection.node, node])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        changeMenu('search')
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (menu) {
          restore(menuOrigin.current)
          setMenu('')
        } else if (node || hit) close()
        else if (view !== 'runs' && frames.length > 1) back(frames.length - 1)
        else if (replay) exit()
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  const crumbs = frames.map((f, i) => {
    const via = s.boards[frames[i - 1]?.board]?.nodes.find((n) => n.id === f.via)
    return i ? (via ? title(via) : s.boards[f.board].title) : dimensions[dimension].name
  })
  const upstream = node && t ? t.path(node.id).slice(0, -1) : []
  const tour = useMemo(() => (board && !tree ? graph.tour(board) : undefined), [board, tree, graph])
  const question =
    frames.length === 1
      ? journey
        ? '从入口到结果'
        : '模块如何协作？'
      : tree
        ? `${t?.action}后，会发生什么？`
        : board?.title
  return (
    <>
      <BoardHeader
        {...{ graph, actions, go, menu, list, context }}
        setMenu={changeMenu}
        toggle={() => {
          if (list && node && tree && t)
            setStack([
              ...frames.slice(0, -1),
              { ...frame!, open: [...new Set([...open, ...t.path(node.id).slice(0, -1)])] },
            ])
          toggle(!list)
        }}
      />
      {notice && (
        <button className="toast" onClick={() => tell('')}>
          {notice}
          <X />
        </button>
      )}
      <div className="workspace">
        <div className="canvas">
          <WorkspaceBar
            {...{ graph, view, context, menu, go, highlight, switchTo, timeline, exit }}
            setMenu={changeMenu}
            boardId={board?.board_id}
          />
          {view === 'runs' ? (
            <HarnessView {...{ runs, actions, work, highlight }} snapshot={s} />
          ) : !graph.home ? (
            s.is_demo ? (
              <main className="empty">示例 · 只读</main>
            ) : (
              <Welcome snapshot={s} />
            )
          ) : !board || !t ? (
            <MissingMap dimension={dimension} project={s} />
          ) : (
            <>
              <div className="map-title">
                {crumbs.length > 1 && (
                  <nav
                    className="crumbs"
                    data-long={crumbs.length > 4 || crumbs.join('').length > 38}
                    aria-label={crumbs.join(' › ')}
                  >
                    <button aria-label="上一级" onClick={() => back(frames.length - 1)}>
                      <ArrowLeft size={16} />
                    </button>
                    {crumbs.map((text, i) => (
                      <button key={i} title={text} onClick={() => back(i + 1)}>
                        {text}
                      </button>
                    ))}
                    <select
                      aria-label="完整路径"
                      value={frames.length}
                      onChange={(e) => back(+e.target.value)}
                    >
                      {crumbs.map((text, i) => (
                        <option key={i} value={i + 1}>
                          {text}
                        </option>
                      ))}
                    </select>
                  </nav>
                )}
                <h1 title={question}>{question}</h1>
                {upstream.length > 2 && (
                  <select
                    className="upstream"
                    value=""
                    aria-label="上游步骤"
                    onChange={(e) => inspect({ node: e.target.value })}
                  >
                    <option value="" disabled>
                      上游步骤
                    </option>
                    {upstream.map((id) => (
                      <option key={id} value={id}>
                        {title(t.nodes.get(id)!)}
                      </option>
                    ))}
                  </select>
                )}
                {tour && (
                  <button className="tour" onClick={() => go(tour.board.board_id)}>
                    试走：{tour.steps.slice(-2).join(' → ')} · {tour.count} 种结果
                  </button>
                )}
              </div>
              <MapView
                key={locationKey}
                {...{ board, graph, memory, list, enter, journey, runOverlay, open }}
                selected={node?.id}
                details={(n) => inspect({ node: n.id })}
                setOpen={(open) => {
                  inspect()
                  setStack([...frames.slice(0, -1), { ...frame!, open }])
                }}
              />
            </>
          )}
        </div>
        {node && board ? (
          <NodeInspector
            key={JSON.stringify([selection.serial, node.id, node.error_cases, node.planned])}
            {...{ board, node, hit, actions, close, drafts, overlayRun, runs }}
            snapshot={s}
            intervene={selection.intervene}
            phase={overlayRun && selection.phase ? resolvePhase(overlayRun, selection.phase) : undefined}
            onOpenRun={timeline}
          />
        ) : (
          hit?.anchor &&
          !selection.node && (
            <aside className="drawer">
              <div className="drawer-head">
                <h3>{hit.snippet}</h3>
                <button autoFocus className="close" aria-label="关闭详情" onClick={close}>
                  <X />
                </button>
              </div>
              <div className="drawer-body">
                <CodePreview
                  key={`${selection.serial}:${line}`}
                  target={hit.anchor}
                  explicitLine={line ?? (hit.kind === 'discovered_entry' ? hit.anchor.line : undefined)}
                  onLine={jump}
                  projectRequest={actions.projectRequest}
                />
              </div>
            </aside>
          )
        )}
      </div>
      {menu === 'search' && (
        <GlobalSearch
          graph={graph}
          projectRequest={actions.projectRequest}
          close={() => changeMenu('')}
          choose={(h) => {
            if (h.board_id && h.node_id) go(h.board_id, h.node_id, h)
            else if (h.anchor) {
              setMenu('')
              setReplay(undefined)
              inspect({ hit: h })
            }
          }}
        />
      )}
    </>
  )
}
function ProjectPicker({
  reason,
  retry,
  projects,
  id,
}: {
  reason: string
  retry: () => void
  projects?: ProjectSummary[]
  id?: string | null
}) {
  return (
    <main className="popover projects">
      <h3>选择项目</h3>
      <p role="alert">{reason}</p>
      <button className="btn" onClick={retry}>
        重试
      </button>
      <ProjectLinks projects={projects} choose={(next) => (next === id ? retry() : pushProjectUrl(next))} />
    </main>
  )
}

const routeMessages: Record<string, string> = {
  ACCESS_DENIED: '当前访问来源未获许可，请通过 glasspipe 打开的本机地址访问。',
  PROJECT_UNKNOWN: '找不到这个项目。请核对链接，或在项目目录运行 glasspipe 后重试。',
  PROJECT_OFFLINE: '项目目录离线。请恢复目录后重试，或选择其他项目。',
  DAEMON_DRAINING: '项目服务正在重启，请稍后重试。未自动重发写入操作。',
  INVALID_SELECTOR: '项目链接无效，请核对项目编号。',
}

const ignoreDefault = () => {}
export function ProjectPage({
  id,
  transport = defaultTransport,
  initialTarget,
}: {
  id: string | null
  transport?: Transport
  initialTarget?: InitialTarget
}) {
  const ide = !transport.capabilities.canSwitchProject
  const actions = useBoards(id, ide ? ignoreDefault : replaceProjectUrl, transport)
  const { snapshot: s, routeError, retry } = actions
  if (!s && (routeError || actions.failed)) {
    const reason = routeError
      ? (routeMessages[routeError.code] ?? routeError.message)
      : '无法连接项目服务，请确认服务已启动。'
    // The host is still bound to this project, so the browser can open it.
    if (ide) return <HostNotice transport={transport} message={reason} retry={retry} bound />
    return <ProjectPicker reason={reason} retry={retry} projects={actions.projects} id={id} />
  }
  return (
    <>
      {actions.notice && (
        <button className="toast" onClick={actions.dismissNotice}>
          {actions.notice}
          <X />
        </button>
      )}
      {s ? (
        <Workspace key={s.project_id} snapshot={s} actions={actions} initialTarget={initialTarget} />
      ) : (
        <div className="loading">正在打开项目地图…</div>
      )}
    </>
  )
}

export function HostNotice({
  transport,
  message,
  retry,
  canSelectFolder,
  bound = false,
}: {
  transport: Transport
  message: string
  retry?: () => void
  canSelectFolder?: boolean
  /** True only when the host holds a verified project URL to open. */
  bound?: boolean
}) {
  return (
    <main className="popover projects host-notice">
      <h3>Glasspipe 项目地图</h3>
      <p role="status">{message}</p>
      <div className="row wrap">
        {retry && (
          <button className="btn" onClick={retry}>
            重试
          </button>
        )}
        {canSelectFolder && (
          <button className="btn" onClick={() => transport.selectFolder?.()}>
            选择工作区文件夹
          </button>
        )}
        {bound && transport.capabilities.canOpenInBrowser && (
          <button className="btn" onClick={() => transport.openInBrowser?.()}>
            <ExternalLink size={15} />
            在浏览器打开
          </button>
        )}
      </div>
    </main>
  )
}

/** Page for every host state except ready. No project is bound, so nothing can open in the browser. */
export function HostStatePage({
  state,
  transport,
}: {
  state: Exclude<IdeHostState, { status: 'ready' }>
  transport: Transport
}) {
  if (state.status === 'loading') return <div className="loading">{state.message || '正在打开项目地图…'}</div>
  return (
    <HostNotice
      transport={transport}
      message={state.message}
      canSelectFolder={state.canSelectFolder}
      retry={state.canRetry ? () => transport.refreshHost?.() : undefined}
    />
  )
}

// The extension binds one folder; its state replaces the URL as the project route.
function IdeApp({ transport }: { transport: Transport }) {
  const [state, setState] = useState<IdeHostState>()
  useEffect(() => transport.subscribeHostState?.(setState), [transport])
  if (!state) return <div className="loading">正在连接编辑器…</div>
  if (state.status !== 'ready') return <HostStatePage state={state} transport={transport} />
  return (
    <ProjectPage
      key={`${state.generation}:${state.project_id}`}
      id={state.project_id}
      transport={transport}
      initialTarget={state.initialTarget}
    />
  )
}

export function App() {
  if (!defaultTransport.capabilities.canSwitchProject)
    return (
      <HostContext.Provider value={defaultTransport}>
        <IdeApp transport={defaultTransport} />
      </HostContext.Provider>
    )
  return <BrowserApp />
}

function BrowserApp() {
  const search = useSyncExternalStore(subscribeProjectRoute, () => window.location.search)
  const route = parseProjectRoute(search)
  const projects = useProjectList(route.kind === 'invalid')
  if (route.kind === 'invalid')
    return <ProjectPicker projects={projects} reason={route.reason} retry={() => window.location.reload()} />
  return <ProjectPage id={route.kind === 'valid' ? route.projectId : null} />
}
