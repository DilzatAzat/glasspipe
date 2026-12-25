import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background, BackgroundVariant, MiniMap, Panel,
  ReactFlow, useReactFlow, useStore, useViewport,
  type NodeProps, type OnNodesChange, type XYPosition,
} from '@xyflow/react'
import { Maximize, Minus, Plus, TriangleAlert } from 'lucide-react'
import { statuses, type PipelineBoard } from './pipeline'
import { Agent, agentStyle } from './Status'
import { LayerBands, ModulePorts, ProtocolEdge, edgesFor, type ModuleNode } from './Architecture'

function ModuleCard({ data: { module, open }, selected }: Pick<NodeProps<ModuleNode>, 'data' | 'selected'>) {
  const { id, title, layer, status, module_path, current_task, detail } = module
  const agent = module.assignee?.trim()
  return (
    <>
      <ModulePorts />
      <button type="button" className="module-card flex h-full w-full flex-col text-left"
        data-status={status} aria-expanded={selected} onClick={() => open(id)}>
        <span className="module-body min-h-0 w-full flex-1">
          <span className="module-meta flex items-center gap-2">
            <span className="truncate" title={layer || id}>{layer || id}</span>
            <span className="ml-auto" />
            {detail.blocker && (
              <span title={detail.blocker} className="shrink-0 text-red-600">
                <TriangleAlert size={15} aria-label="存在卡点" />
              </span>
            )}
            <span className="lamp shrink-0" style={{ background: statuses[status].color }}
              title={statuses[status].text} aria-label={statuses[status].text} />
          </span>
          <span className="module-title line-clamp-2" title={title}>{title}</span>
          {module_path && <code className="module-path block truncate" title={module_path}>{module_path}</code>}
        </span>
        {agent && (
          <span className="agent-strip w-full shrink-0" style={agentStyle(agent)}>
            <Agent name={agent} status={status} />
            {current_task && <span className="block truncate" title={current_task}>{current_task}</span>}
          </span>
        )}
      </button>
    </>
  )
}

const nodeTypes = { module: ModuleCard }
const edgeTypes = { protocol: ProtocolEdge }
const fitOptions = { padding: { x: '5%', top: '86px', bottom: '102px' }, maxZoom: 1.2 } as const

function CanvasTools({ layout }: { layout: string }) {
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow()
  const { zoom } = useViewport()
  const width = useStore(state => state.width)
  const height = useStore(state => state.height)

  // Reframe a replaced graph or resized pane, never a status update or local drag.
  useEffect(() => {
    if (width && height) void fitView({ ...fitOptions, duration: 220 })
  }, [layout, width, height, fitView])

  return (
    <Panel position="bottom-left" className="canvas-tools flex items-center" aria-label="画布缩放">
      <button className="icon-button" title="缩小" aria-label="缩小" onClick={() => zoomOut({ duration: 180 })}><Minus size={17} /></button>
      <button className="zoom-level tabular-nums" title="还原到 100%" onClick={() => zoomTo(1, { duration: 180 })}>{Math.round(zoom * 100)}%</button>
      <button className="icon-button" title="放大" aria-label="放大" onClick={() => zoomIn({ duration: 180 })}><Plus size={17} /></button>
      <span className="mx-1.5 h-5 w-px bg-slate-200" />
      <button className="icon-button" title="适应画布 (Fit View)" aria-label="适应画布" onClick={() => fitView({ ...fitOptions, duration: 260 })}>
        <Maximize size={16} />
      </button>
    </Panel>
  )
}

interface CanvasProps {
  board: PipelineBoard
  selected?: string
  open: (id: string) => void
  close: () => void
}

export function PipelineCanvas({ board, selected, open, close }: CanvasProps) {
  // The protocol has no position mutation. Bind a local move to its server origin.
  const [moves, setMoves] = useState(new Map<string, XYPosition>())
  const { origins, layout } = useMemo(() => {
    const origins = new Map(board.nodes.map(({ id, position }) => [
      id, JSON.stringify([board.board_id, id, position.x, position.y]),
    ]))
    return { origins, layout: JSON.stringify([...origins.values()]) }
  }, [board])
  const onNodesChange: OnNodesChange<ModuleNode> = useCallback(changes => {
    const positions = changes.filter(change => change.type === 'position')
    if (!positions.length) return
    setMoves(previous => {
      const next = new Map(previous)
      for (const change of positions) {
        const key = origins.get(change.id)
        if (key && change.position) next.set(key, change.position)
      }
      return next
    })
  }, [origins])
  const nodes: ModuleNode[] = board.nodes.map(module => {
    const agent = module.assignee?.trim()
    // Reserve the two-line module heading; the overlay only adds its visible rows.
    const stripHeight = agent ? (module.current_task ? 56 : 36) : 0
    const size = { width: 230, height: 106 + stripHeight }
    return {
      id: module.id,
      type: 'module',
      ...size, measured: size,
      position: moves.get(origins.get(module.id)!) ?? module.position,
      data: { module, open },
      selected: selected === module.id,
    }
  })
  const edges = edgesFor(board.edges, nodes)

  if (!nodes.length) {
    return (
      <div role="status" className="empty-state grid h-full place-items-center text-sm text-slate-600">
        画布暂无模块，等待同步架构。
      </div>
    )
  }

  return (
    <div className="canvas absolute inset-0">
      <ReactFlow<ModuleNode> key={board.board_id} nodes={nodes} nodeTypes={nodeTypes} edgeTypes={edgeTypes} edges={edges}
        nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null}
        nodesFocusable={false} edgesFocusable={false} onNodesChange={onNodesChange}
        onPaneClick={close} minZoom={0.05} maxZoom={2.5} fitView fitViewOptions={fitOptions}>
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.15} color="#cbd5e1" />
        <LayerBands nodes={nodes} />
        <CanvasTools layout={layout} />
        <MiniMap<ModuleNode> pannable zoomable ariaLabel="画布缩略图" nodeBorderRadius={10}
          nodeColor={node => statuses[node.data.module.status].color}
          maskColor="rgba(226,232,240,0.65)" maskStrokeColor="#adc5ef" />
      </ReactFlow>
    </div>
  )
}
