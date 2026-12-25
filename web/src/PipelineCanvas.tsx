import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background, BackgroundVariant, MiniMap, Panel,
  ReactFlow, useReactFlow, useStore, useViewport,
  type OnNodesChange, type XYPosition,
} from '@xyflow/react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { statuses, type PipelineBoard } from './pipeline'
import { NodeCard, cardLayout } from './NodeCard'
import type { Rollup } from './hierarchy'
import { LayerBands, ProtocolEdge, edgesFor, type ModuleNode } from './Architecture'

const nodeTypes = { module: NodeCard }
const edgeTypes = { protocol: ProtocolEdge }
const architectureFit = { padding: { x: '5%', top: '86px', bottom: '102px' }, maxZoom: 1.2 } as const

const treeFit = { padding: { left: '4%', right: '14%', top: '24px', bottom: '65px' }, maxZoom: 1.2 } as const

function CanvasTools({ layout, tree }: { layout: string; tree: boolean }) {
  const fitOptions = tree ? treeFit : architectureFit
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow()
  const { zoom } = useViewport()
  const width = useStore(state => state.width)
  const height = useStore(state => state.height)

  // Reframe a replaced graph or resized pane, never a status update or local drag.
  useEffect(() => {
    if (width && height) void fitView({ ...fitOptions, duration: 220 })
  }, [layout, width, height, fitView, fitOptions])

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
  summaries: Map<string, Rollup>
  navigate: (boardId: string) => void
  selected?: string
  open: (id: string) => void
  close: () => void
}

export function PipelineCanvas({ board, selected, open, close, summaries, navigate }: CanvasProps) {
  const tree = board.view_mode === 'tree'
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
    const summary = summaries.get(module.id)
    const { width, height } = cardLayout(module, summary)
    return {
      id: module.id,
      type: 'module',
      width, height, measured: { width, height },
      position: moves.get(origins.get(module.id)!) ?? module.position,
      data: { module, open, summary, navigate, tree },
      selected: selected === module.id,
    }
  })
  const edges = edgesFor(board.edges, nodes)

  if (!nodes.length) {
    return (
      <div role="status" className="empty-state grid h-full place-items-center text-sm text-slate-600">
        画布暂无节点，等待同步架构。
      </div>
    )
  }

  return (
    <div className="canvas absolute inset-0">
      <ReactFlow<ModuleNode> key={board.board_id} nodes={nodes} nodeTypes={nodeTypes} edgeTypes={edgeTypes} edges={edges}
        nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null}
        nodesFocusable={false} edgesFocusable={false} onNodesChange={onNodesChange}
        onPaneClick={close} minZoom={0.05} maxZoom={2.5} fitView fitViewOptions={tree ? treeFit : architectureFit}>
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.15} color="#cbd5e1" />
        {!tree && <LayerBands nodes={nodes} />}
        <CanvasTools layout={layout} tree={tree} />
        <MiniMap<ModuleNode> pannable zoomable ariaLabel="画布缩略图" nodeBorderRadius={10}
          nodeColor={node => statuses[node.data.module.status].color}
          maskColor="rgba(226,232,240,0.65)" maskStrokeColor="#adc5ef" />
      </ReactFlow>
    </div>
  )
}
