import {
  ArrowDown,
  ArrowRight,
  ChevronRight,
  FileCode2,
  GitFork,
  Layers,
  Network,
  Route as RouteIcon,
} from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { KindBadge, preview, Signals } from './NodeCard'
import { PipelineCanvas } from './PipelineCanvas'
import type { PipelineBoard, PipelineEdge, PipelineNode } from './pipeline'
import type { Hierarchy, Navigate } from './hierarchy'
import { edgeNames, routes, type Step } from './routes'

interface Props {
  graph: Hierarchy
  board: PipelineBoard
  selected?: string
  navigate: Navigate
}

function Module({ graph, board, selected, navigate, node }: Props & { node: PipelineNode }) {
  const child = graph.children.get(node)
  const tree = board.view_mode === 'tree'
  const text = tree ? preview(node) : node.spec?.responsibility || node.trigger
  const outgoing = tree ? [] : board.edges.filter((e) => e.source === node.id)
  return (
    <article className="module" data-selected={selected === node.id} data-kind={node.kind ?? 'module'}>
      <button className="module-body" onClick={() => navigate(board.board_id, node.id)}>
        <span className="row wrap">
          <KindBadge kind={node.kind} />
          {!tree && (
            <span className="meta row">
              <FileCode2 size={13} />
              {node.anchors?.length ?? 0} 个锚点
            </span>
          )}
          <Signals items={graph.signals.get(node)} />
        </span>
        <strong>{node.title}</strong>
        {text && <span className="summary">{text}</span>}
      </button>
      {!!outgoing.length && (
        <div className="dependencies">
          {outgoing.map((e) => {
            const target = board.nodes.find((n) => n.id === e.target)
            return (
              <button key={e.id} disabled={!target} onClick={() => navigate(board.board_id, e.target)}>
                <ArrowRight size={15} />
                <span>
                  {edgeNames[e.kind ?? 'call']}
                  {e.label && ` · ${e.label}`}
                </span>
                {target?.title ?? e.target}
              </button>
            )
          })}
        </div>
      )}
      {child && (
        <button className="drill" onClick={() => navigate(child.board_id)}>
          展开行为路线 <ChevronRight size={15} />
          {child.nodes.length}
        </button>
      )}
    </article>
  )
}

function Branches(props: Props) {
  const { board, navigate } = props
  const { result, incoming, merge, guard } = useMemo(() => routes(board), [board])
  const transition = (edge: PipelineEdge) => edge.label || edgeNames[edge.kind ?? 'flow']
  const spine = (steps: Step[]) =>
    steps.map(({ node, transition: edge }) => (
      <Fragment key={node.id}>
        {edge && (
          <div className="transition">
            <ArrowDown size={16} />
            {transition(edge)}
          </div>
        )}
        <Module {...props} node={node} />
      </Fragment>
    ))
  return result.map(({ steps, lanes, section }) => {
    const first = steps[0].node
    const fork = lanes.length > 1
    return (
      <section className="route" key={first.id}>
        {section !== '入口' && (
          <div className="route-title">
            <h3>{section === '旁路' ? '并列触发 / 旁路保护' : section === '汇合' ? '汇合点' : '分支续接'}</h3>
            {incoming.get(first.id)?.map((e) => (
              <button className="link" key={e.id} onClick={() => navigate(board.board_id, e.source)}>
                来自 {board.nodes.find((n) => n.id === e.source)?.title} · {transition(e)}
              </button>
            ))}
          </div>
        )}
        {spine(steps)}
        {fork && (
          <div className="fork-head">
            <GitFork size={16} />
            {lanes.length} 条分支
          </div>
        )}
        <div className={fork ? 'lanes' : ''}>
          {lanes.map(({ edge, steps, link, exit }) => (
            <div className="lane" key={edge.id}>
              <div className="condition">
                {fork ? <GitFork size={14} /> : <ArrowDown size={15} />}
                {edge.label || (fork ? '分支' : transition(edge))}
              </div>
              {spine(steps)}
              {link && (
                <button className="join" onClick={() => navigate(board.board_id, link.id)}>
                  {exit?.label && `${exit.label} · `}↳{' '}
                  {merge(link) || (exit ?? edge).kind === 'merge' ? '汇入' : guard(link) ? '旁路' : '转至'}：
                  {link.title}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    )
  })
}

export function FlowWorkspace(props: Props) {
  const { board, graph, navigate, selected } = props
  const [topology, setTopology] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const path = graph.trail(board)
  const tree = board.view_mode === 'tree'
  const groups = new Map<string, PipelineNode[]>()
  for (const node of board.nodes) {
    const group = node.layer?.trim() || ''
    groups.set(group, [...(groups.get(group) ?? []), node])
  }
  useEffect(() => {
    scroll.current?.querySelector('.module[data-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, topology])
  return (
    <main className="workspace">
      <div className="workspace-title">
        <div className="row">
          <span className="crumbs">
            {path.slice(0, -1).map((b) => (
              <button key={b.board_id} onClick={() => navigate(b.board_id)}>
                {b.title} ›{' '}
              </button>
            ))}
            {tree ? '行为路线' : '架构概览'}
          </span>
          <button className="btn small" aria-pressed={topology} onClick={() => setTopology(!topology)}>
            {topology ? (
              <>
                <RouteIcon size={15} />
                返回阅读
              </>
            ) : (
              <>
                <Network size={15} />
                拓扑预览
              </>
            )}
          </button>
        </div>
        <h1>{board.title}</h1>
      </div>
      {topology ? (
        <div className="canvas-wrap">
          <PipelineCanvas
            board={board}
            graph={graph}
            selected={selected}
            open={(id) => navigate(board.board_id, id)}
            close={() => navigate(board.board_id)}
            navigate={navigate}
          />
        </div>
      ) : (
        <div className="reading" ref={scroll}>
          {!board.nodes.length && <p className="empty">当前画布还没有节点。</p>}
          {tree ? (
            <Branches {...props} />
          ) : (
            [...groups].map(([name, nodes]) => (
              <section key={name} className="layer">
                {name && (
                  <h3>
                    <Layers size={15} />
                    {name}
                  </h3>
                )}
                {nodes.map((n) => (
                  <Module key={n.id} node={n} {...props} />
                ))}
              </section>
            ))
          )}
        </div>
      )}
    </main>
  )
}
