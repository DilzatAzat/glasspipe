import {
  BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, ViewportPortal, getBezierPath,
  type Edge, type EdgeProps, type Node,
} from '@xyflow/react'
import { Layers } from 'lucide-react'
import type { PipelineEdge, PipelineNode } from './pipeline'

export type ModuleNode = Node<{ module: PipelineNode; open: (id: string) => void }, 'module'> & {
  width: number
  height: number
}

// Draw in flow coordinates, behind both the edges and the draggable modules.
export function LayerBands({ nodes }: { nodes: ModuleNode[] }) {
  const layers = new Map<string, ModuleNode[]>()
  for (const node of nodes) {
    const layer = node.data.module.layer?.trim()
    if (!layer) continue
    if (!layers.has(layer)) layers.set(layer, [])
    layers.get(layer)!.push(node)
  }
  if (!layers.size) return null

  const groups = Array.from(layers, ([name, members]) => ({
    name, members,
    left: Math.min(...members.map(n => n.position.x)),
    right: Math.max(...members.map(n => n.position.x + n.width)),
  }))
  return (
    <ViewportPortal>
      {groups.map(group => {
        const { name, members, left, right } = group
        // Align normal columns; use individual bounds for hand-positioned rows.
        const overlaps = groups.some(other => other !== group && other.left < right && other.right > left)
        const extent = overlaps ? members : nodes
        const top = Math.min(...extent.map(n => n.position.y)) - 58
        const bottom = Math.max(...extent.map(n => n.position.y + n.height)) + 18
        return (
          <div className="layer-band absolute" key={name}
            style={{ left: left - 16, top, width: right - left + 32, height: bottom - top }}>
            <div className="flex items-center gap-2">
              <Layers size={15} className="shrink-0" />
              <span className="truncate">{name}</span>
              <span className="ml-auto text-xs tabular-nums text-slate-500">{members.length}</span>
            </div>
          </div>
        )
      })}
    </ViewportPortal>
  )
}

export function ModulePorts() {
  return Object.values(Position).map(side => (
    <span key={side}>
      <Handle type="source" position={side} id={side} />
      <Handle type="target" position={side} id={side} />
    </span>
  ))
}

type Protocol = Edge<{ detour?: number }, 'protocol'>

export function edgesFor(edges: PipelineEdge[], nodes: ModuleNode[]): Protocol[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const result: Protocol[] = []
  const firstRow = Math.min(...nodes.map(node => node.position.y))
  for (const edge of edges) {
    const from = byId.get(edge.source)
    const to = byId.get(edge.target)
    if (!from || !to) continue
    const animated = from.data.module.status === 'in_progress' || to.data.module.status === 'in_progress'
    const color = animated ? '#4685ef' : '#94a3b8'
    const dx = to.position.x - from.position.x
    const dy = to.position.y - from.position.y
    const vertical = Math.abs(dx) < from.width
    const sourceHandle = vertical ? (dy > 0 ? Position.Bottom : Position.Top)
      : (dx > 0 ? Position.Right : Position.Left)
    const targetHandle = vertical ? (dy > 0 ? Position.Top : Position.Bottom)
      : (dx > 0 ? Position.Left : Position.Right)

    // For shortcuts over intermediate columns, split traffic above and below them.
    let detour: number | undefined
    if (Math.abs(dx) > from.width * 2) {
      const left = Math.min(from.position.x, to.position.x) + from.width
      const right = Math.max(from.position.x, to.position.x)
      const between = nodes.filter(n => n.position.x >= left && n.position.x + n.width <= right)
      const start = from.position.y + from.height / 2
      const end = to.position.y + to.height / 2
      const obstructed = between.some(n => n.position.y < Math.max(start, end) + 22
        && n.position.y + n.height > Math.min(start, end) - 22)
      if (obstructed) {
        const top = Math.min(...between.map(n => n.position.y))
        const bottom = Math.max(...between.map(n => n.position.y + n.height))
        const roomAbove = top - firstRow > 60
        detour = roomAbove && start < (top + bottom) / 2 ? top - 36 : bottom + 36
      }
    }
    result.push({
      ...edge, animated, type: 'protocol', sourceHandle, targetHandle, data: { detour },
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color },
      style: { stroke: color, strokeWidth: 1.8 },
    })
  }
  return result
}

export function ProtocolEdge(props: EdgeProps<Protocol>) {
  const { id, label, style, markerEnd, sourceX, targetX, sourceY, targetY, sourcePosition } = props
  const [curve, midX, midY] = getBezierPath(props)
  const vertical = sourcePosition === Position.Top || sourcePosition === Position.Bottom
  const gap = Math.abs(targetX - sourceX)
  const detour = props.data?.detour
  const offset = Math.sign(targetX - sourceX) * 22
  const path = detour === undefined ? curve :
    `M${sourceX},${sourceY} h${offset} V${detour} H${targetX - offset} V${targetY} H${targetX}`
  const width = vertical ? 100 : Math.min(154, Math.max(52, gap - 14))
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div className="protocol-label" data-vertical={vertical} title={String(label)}
            style={{ left: midX, top: detour ?? midY, maxWidth: width }}>{label}</div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
