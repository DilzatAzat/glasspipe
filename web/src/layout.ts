import { side, title, topology } from './model'
import type { PipelineBoard, PipelineEdge } from './pipeline'

export interface Box {
  id: string
  x: number
  y: number
  w: number
  h: number
  rank: number
  guard: boolean
}
export interface Wire {
  edge: PipelineEdge
  d: string
  x: number
  y: number
  width: number
}

const metrics = new Map<string, number>()
let context: CanvasRenderingContext2D | null
function measure(text: string, size = 13) {
  if (typeof document === 'undefined') return text.length * size
  const key = `${size}:${text}`
  if (!metrics.has(key)) {
    context ??= document.createElement('canvas').getContext('2d')
    if (context)
      context.font = `${size === 16 ? 600 : 550} ${size}px ${getComputedStyle(document.body).fontFamily}`
    metrics.set(key, Math.ceil(context?.measureText(text).width ?? text.length * size))
  }
  return metrics.get(key)!
}

// Reduce gaps before card padding. Reserve each extra title line at full font size.
export function fitRootRows(height: number, rows: number[], guards: number[]) {
  const remaining = height - 20 - [...rows, ...guards].reduce((s, h) => s + h, 0) - guards.length * 12
  const guard = remaining >= rows.length * 78 + guards.length * 56 ? 56 : 52
  const room = remaining - guard * guards.length
  const gap = Math.min(16, Math.max(8, Math.floor((room - rows.length * 66) / (rows.length - 1))))
  return {
    guard,
    gap,
    card: Math.max(56, Math.min(72, Math.floor((room - gap * (rows.length - 1)) / rows.length))),
  }
}

// Rank the visible DAG only. Leave return paths and long jumps in separate outside lanes.
function ranks(ids: string[], edges: PipelineEdge[]) {
  const active = new Set<string>(),
    seen = new Set<string>(),
    back = new Set<PipelineEdge>(),
    order: string[] = []
  function visit(id: string) {
    if (seen.has(id)) return
    active.add(id)
    seen.add(id)
    for (const e of edges)
      if (e.source === id) {
        if (active.has(e.target)) back.add(e)
        else visit(e.target)
      }
    active.delete(id)
    order.unshift(id)
  }
  ids.forEach(visit)
  const rank = new Map(ids.map((id) => [id, 0]))
  for (const id of order)
    for (const e of edges)
      if (e.source === id && !back.has(e))
        rank.set(e.target, Math.max(rank.get(e.target)!, rank.get(id)! + 1))
  return rank
}

export function layout(
  b: PipelineBoard,
  expanded: string[],
  available: number,
  height: number,
  journey = false,
) {
  const t = topology(b),
    tree = b.view_mode === 'tree'
  const visible = new Set(tree ? t.roots.map((n) => n.id) : t.nodes.keys())
  if (tree)
    for (const id of visible) if (expanded.includes(id)) for (const e of t.next(id)) visible.add(e.target)
  const edges = t.edges.filter(
    (e) => visible.has(e.source) && visible.has(e.target) && (!tree || expanded.includes(e.source)),
  )
  const rank = ranks([...visible], edges)
  // Unlinked blueprint modules still need spatial grouping. Do not invent calls.
  if (!tree && !edges.length) {
    const roles = b.nodes.map((n) => {
      const name = [n.layer, n.short_title, n.title].join(' ')
      if (n.kind === 'page' || /前端|客户端|入口|网页|frontend|client/i.test(name)) return 0
      if (/网关|路由|gateway|router/i.test(name)) return 1
      if (/依赖|部署|存储|数据库|缓存|infra|storage|database/i.test(name)) return 3
      return 2
    })
    const groups = [...new Set(roles)].sort()
    b.nodes.forEach((n, i) =>
      rank.set(n.id, groups.length === 1 ? Math.floor(i / 3) : groups.indexOf(roles[i])),
    )
  }
  const count = Math.max(0, ...rank.values()) + 1
  const columns = Array.from({ length: count }, () => [] as string[])
  const guards = new Set(
    edges
      .filter(
        (e) =>
          tree &&
          side(e) &&
          (!journey || t.next(e.source).length > 1) &&
          !t.next(e.target).length &&
          edges.filter((x) => x.target === e.target).length === 1,
      )
      .map((e) => e.target),
  )
  for (const id of visible) if (!guards.has(id)) columns[rank.get(id)!].push(id)
  const jumps = edges.filter((e) => rank.get(e.target)! - rank.get(e.source)! !== 1)
  const margin = jumps.some((e) => rank.get(e.target)! <= rank.get(e.source)!) ? 36 : 5
  const top = jumps.length ? jumps.length * 50 + 20 : 0
  const flow = journey && tree
  const dense = available < count * 280 + (count - 1) * 112
  const gaps = columns.slice(1).map((_, i) => {
    const widths = edges
      .filter((e) => rank.get(e.source) === i && rank.get(e.target) === i + 1 && !guards.has(e.target))
      .map((e) => measure(e.label || ''))
    const budget = Math.min(115, Math.max(0, ...widths))
    // A straight, single wire does not spend a quarter of its slot on a trunk.
    const straight = columns[i].length === 1 && columns[i + 1].length === 1
    return Math.max(dense ? 72 : 112, Math.ceil((budget + 22) / (straight ? 1 : 0.76)) + 2)
  })
  const inner = available - 2 * margin
  const laneWidth = gaps.reduce((sum, g) => sum + g, 0)
  const compact = tree && count === 3 && inner - laneWidth < 750
  const min = columns.map((_, i) => {
    if (compact) return (inner - laneWidth < 550 ? [116, 130, 190] : [152, 168, 250])[i]
    if (!tree) return 146
    return count === 2 ? (i ? 260 : 194) : 184
  })
  const minimum = min.reduce((sum, w) => sum + w, 0)
  const width = Math.max(minimum + laneWidth, Math.min(inner, count * (tree ? 552 : 460)))
  const free = width - minimum - laneWidth
  const weights = columns.map((_, i) => (tree && i === count - 1 ? 1.65 : 1))
  const total = weights.reduce((sum, w) => sum + w, 0)
  const widths = min.map((w, i) => w + (free * weights[i]) / total)
  const positions = [margin]
  for (let i = 1; i < count; i++) positions.push(positions[i - 1] + widths[i - 1] + gaps[i - 1])
  const rows = Math.max(...columns.map((c) => c.length), 1)
  const fan =
    tree &&
    count === 2 &&
    !jumps.length &&
    columns[0].length === 1 &&
    rows >= 5 &&
    edges.length === visible.size - 1
  const extra = (id: string) => {
    const n = t.nodes.get(id)!
    const w = widths[rank.get(id)!]
    const controls =
      (n.child_board_id || (tree && t.next(id).length) ? 66 : 0) + ((n.error_cases?.length || 0) > 1 ? 40 : 0)
    const inset = w > 342 ? 72 : w > 232 ? 47 : 39
    return measure(title(n), 16) > w - controls - inset ? 21 : 0
  }
  const fitted = fan ? fitRootRows(height - top, columns[1].map(extra), [...guards].map(extra)) : undefined
  const cardHeight = (id: string) => {
    if (fitted && guards.has(id)) return fitted.guard + extra(id)
    if (fitted && rank.get(id)) return fitted.card + extra(id)
    if (fitted) return 82 + extra(id)
    return (tree ? (guards.has(id) ? 56 : flow ? 68 : 64) : 82) + extra(id)
  }
  const guardSpace = [...guards].reduce((h, id) => h + cardHeight(id) + 12, 0)
  const maxHeight = Math.max(0, ...columns.map((col) => col.reduce((h, id) => h + cardHeight(id), 0)))
  const rowGap =
    fitted?.gap ??
    Math.max(
      tree ? 8 : 24,
      Math.min(
        tree ? 24 : 60,
        Math.floor((height - top - 20 - guardSpace - maxHeight) / Math.max(1, rows - 1)),
      ),
    )
  const extents = columns.map((col) => col.reduce((h, id) => h + cardHeight(id) + rowGap, 0) - rowGap)
  const main = Math.max(...extents, 0) + 20
  const boxes = new Map<string, Box>()
  columns.forEach((column, i) => {
    let cursor = top + (main - extents[i]) / 2
    for (const id of column) {
      const h = cardHeight(id)
      const cause = flow && column.length === 1 ? t.parents.get(id) : undefined
      const aligned = cause && side(cause) ? boxes.get(cause.source)?.y : undefined
      boxes.set(id, {
        id,
        x: positions[i],
        y: aligned ?? cursor + h / 2,
        w: widths[i],
        h,
        rank: i,
        guard: false,
      })
      cursor += h + rowGap
    }
  })
  let bottom = top + main
  for (const id of guards) {
    const i = rank.get(id)!,
      parent = boxes.get(edges.find((e) => e.target === id)!.source)!,
      h = cardHeight(id)
    // If vertical space runs out, use the idle column under the root instead.
    const below = parent.y + parent.h / 2 + 56
    const tuck = fan && guards.size === 1 && bottom + guardSpace > height && below + h <= bottom - 10
    const y = tuck ? below + h / 2 : bottom + 2 + h / 2
    boxes.set(id, {
      id,
      x: tuck ? parent.x : positions[i],
      y,
      w: tuck ? parent.w : widths[i],
      h,
      rank: i,
      guard: true,
    })
    bottom = Math.max(bottom, y + h / 2 + 10)
  }
  const wires: Wire[] = edges.map((edge) => {
    const a = boxes.get(edge.source)!,
      z = boxes.get(edge.target)!
    const incoming = edges.filter((e) => e.target === z.id)
    const offset =
      (incoming.indexOf(edge) - (incoming.length - 1) / 2) * Math.min(26, (z.h - 16) / incoming.length)
    const targetY = z.y + offset
    const x = a.x + a.w,
      y = a.y,
      end = z.x - 2,
      dy = targetY - y,
      sign = Math.sign(dy),
      r = Math.min(11, Math.abs(dy) / 2)
    const lane = jumps.indexOf(edge)
    if (lane >= 0) {
      const h = top - 20 - 50 * lane,
        out = x + 24,
        into = end - 12
      // Use free top ports where possible; a long link must not run through adjacent labels.
      if (a.id !== z.id && columns[a.rank][0] === a.id && columns[z.rank][0] === z.id) {
        const start = a.x + a.w / 2,
          finish = z.x + z.w / 2,
          dir = Math.sign(finish - start) || 1
        return {
          edge,
          d: `M${start} ${a.y - a.h / 2}V${h + 10}q0 -10 ${10 * dir} -10H${finish - 10 * dir}q${10 * dir} 0 ${10 * dir} 10V${z.y - z.h / 2 - 2}`,
          x: (start + finish) / 2,
          y: h,
          width: Math.abs(start - finish) - 20,
        }
      }
      return {
        edge,
        d: `M${x} ${y}H${out - 9}q9 0 9 -9V${h + 9}q0 -9 ${into > out ? 9 : -9} -9H${into + (into > out ? -9 : 9)}Q${into} ${h} ${into} ${h + 9}V${targetY - 9}q0 9 9 9H${end}`,
        x: (out + into) / 2,
        y: h,
        width: Math.abs(into - out),
      }
    }
    if (z.guard && z.x === a.x) {
      const mid = a.x + a.w / 2,
        start = a.y + a.h / 2,
        finish = z.y - z.h / 2
      return { edge, d: `M${mid} ${start}V${finish - 2}`, x: mid, y: (start + finish) / 2, width: a.w }
    }
    if (z.guard && ![...boxes.values()].some((p) => p.rank === a.rank && p.y > y)) {
      const start = a.x + a.w * 0.45
      return {
        edge,
        d: `M${start} ${y + a.h / 2} V${z.y - 10}q0 10 10 10H${end}`,
        x: (start + end) / 2,
        y: z.y,
        width: end - start - 16,
      }
    }
    const split = edges.filter((e) => e.source === a.id && !side(e)).length > 1
    const k = x + (end - x) * (split || dy ? 0.24 : 0.45)
    const d = !dy
      ? `M${x} ${y}H${end}`
      : `M${x} ${y}H${k - r}q${r} 0 ${r} ${sign * r}V${targetY - sign * r}q0 ${sign * r} ${r} ${sign * r}H${end}`
    return {
      edge,
      d,
      x: ((split || dy ? k : x) + end) / 2 - 4,
      y: targetY,
      width: end - (split || dy ? k : x) - 14,
    }
  })
  // Derive the highlighted route from *visible* edges; collapsed parents cannot own a merge.
  const shown = topology({ ...b, nodes: b.nodes.filter((n) => visible.has(n.id)), edges })
  return { shown, dense, boxes: [...boxes.values()], wires, width: width + margin * 2, height: bottom }
}
