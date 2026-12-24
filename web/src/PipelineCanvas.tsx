import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background, BackgroundVariant, Handle, MarkerType, MiniMap, Panel, Position,
  ReactFlow, useReactFlow, useStore, useViewport,
  type Edge, type Node, type NodeProps, type OnNodesChange, type XYPosition,
} from '@xyflow/react'
import { ChevronRight, Maximize, Minus, Plus, TriangleAlert } from 'lucide-react'
import { statuses, type PipelineBoard, type PipelineNode } from './pipeline'
import { Assignee, Status } from './Status'

type Task = Node<{ task: PipelineNode; open: (id: string) => void }, 'task'>

function TaskCard({ data: { task, open }, selected }: NodeProps<Task>) {
  return (
    <>
      <Handle type="target" position={Position.Left} />
      <button type="button" className="task-card flex h-full w-full flex-col text-left"
        data-status={task.status} aria-expanded={selected} onClick={() => open(task.id)}>
        <span className="flex w-full items-center gap-2">
          <Status status={task.status} />
          <span className="ml-auto truncate font-mono text-xs text-slate-500" title={task.id}>{task.id}</span>
          {task.detail.blocker && (
            <span title={task.detail.blocker} className="shrink-0 text-red-600">
              <TriangleAlert size={17} aria-label="存在卡点" />
            </span>
          )}
        </span>
        <span className="task-title line-clamp-2" title={task.title}>{task.title}</span>
        <span className="mt-auto flex w-full items-center justify-between gap-2">
          <Assignee name={task.assignee} />
          <ChevronRight size={16} className="shrink-0 text-slate-400" />
        </span>
      </button>
      <Handle type="source" position={Position.Right} />
    </>
  )
}

const cardSize = { width: 216, height: 128 }
const nodeTypes = { task: TaskCard }
const fitOptions = { padding: 0.16, maxZoom: 1.2 }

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

function edgesFor(board: PipelineBoard): Edge[] {
  const active = new Set(board.nodes.filter(n => n.status === 'in_progress').map(n => n.id))
  return board.edges.map(edge => {
    const animated = active.has(edge.source) || active.has(edge.target)
    const color = animated ? '#4685ef' : '#94a3b8'
    return {
      ...edge, animated,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color },
      style: { stroke: color, strokeWidth: 1.8 },
      labelStyle: { fill: '#52617a', fontSize: 12 },
      labelBgStyle: { fill: '#f8fafc' },
    }
  })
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
  const onNodesChange: OnNodesChange<Task> = useCallback(changes => {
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
  const nodes: Task[] = board.nodes.map(task => ({
    id: task.id,
    type: 'task',
    ...cardSize, measured: cardSize,
    position: moves.get(origins.get(task.id)!) ?? task.position,
    data: { task, open },
    selected: selected === task.id,
  }))
  const edges = useMemo(() => edgesFor(board), [board])

  if (!nodes.length) {
    return (
      <div role="status" className="empty-state grid h-full place-items-center text-sm text-slate-600">
        画布暂无节点，等待同步流水线。
      </div>
    )
  }

  return (
    <div className="canvas absolute inset-0">
      <ReactFlow<Task> key={board.board_id} nodes={nodes} nodeTypes={nodeTypes} edges={edges}
        nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null}
        nodesFocusable={false} edgesFocusable={false} onNodesChange={onNodesChange}
        onPaneClick={close} minZoom={0.05} maxZoom={2.5} fitView fitViewOptions={fitOptions}>
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.15} color="#cbd5e1" />
        <CanvasTools layout={layout} />
        <MiniMap<Task> pannable zoomable ariaLabel="画布缩略图" nodeBorderRadius={10}
          nodeColor={node => statuses[node.data.task.status].color}
          maskColor="rgba(226,232,240,0.65)" maskStrokeColor="#adc5ef" />
      </ReactFlow>
    </div>
  )
}
