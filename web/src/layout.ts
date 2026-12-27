import { effectLabel, journeySubtitle, side, title, topology } from './model'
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

// Approximate the 14px subtitle in the system font: Latin glyphs usually take
// about half the width of CJK glyphs. Leave room for the controls separately.
function subtitleWidth(text: string) {
  return Array.from(text).reduce((w, ch) => w + (/^[\x20-\x7e]$/.test(ch) ? 8 : 14), 0)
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
  const dense = !tree && available < count * 210 + (count - 1) * 90
  const gutter = dense ? (count >= 5 ? 82 : 68) : 92
  const flow = journey && tree
  // Measure each journey column independently. Keep the two-column overview compact,
  // but let deep paths scroll horizontally instead of squeezing the text or the wires.
  const preferred: number[] = columns.map(() => (count < 3 ? 258 : 210))
  if (flow)
    for (const id of visible) {
      const n = t.nodes.get(id)!,
        i = rank.get(id)!
      const extra =
        n.child_board_id || t.next(id).length || n.error_cases?.[0]?.code || (n.error_cases?.length ?? 0) > 1
          ? 52
          : 0
      const badge = effectLabel(n)
      const heading = title(n).length * 16 + (badge ? 28 + badge.length * 12 : 0)
      const body = Math.max(subtitleWidth(journeySubtitle(n)), heading)
      const inset = (n.kind === 'page' ? 84 : 68) + extra
      preferred[i] = Math.max(preferred[i], Math.min(458, inset + body))
    }
  const minimum = preferred.reduce((a, w) => a + w, 0) + (count - 1) * 114
  const width = flow
    ? Math.max(minimum, Math.min(available - 2 * margin, count * 508))
    : Math.max(
        available - 2 * margin,
        tree ? (count === 3 ? 804 : count * 197 + (count - 1) * 114) : count * 148 + (count - 1) * gutter,
      )
  const compact = !flow && tree && count === 3
  const widths = columns.map((_, i) =>
    flow
      ? preferred[i] + Math.min(76, (width - minimum) / count)
      : compact
        ? [Math.min(200, width * 0.219), Math.min(196, width * 0.205), Math.min(280, width * 0.28)][i]
        : Math.min(tree ? 310 : 246, (width - (count - 1) * (tree ? 118 : gutter)) / count),
  )
  const gap = (width - widths.reduce((a, x) => a + x, 0)) / Math.max(1, count - 1)
  const gaps = columns.map((_, i) => (compact ? gap * (i === 0 ? 0.8 : 1.2) : gap))
  const positions = [count === 1 ? (width - widths[0]) / 2 + margin : margin]
  for (let i = 1; i < count; i++) positions.push(positions[i - 1] + widths[i - 1] + gaps[i - 1])
  const rows = Math.max(...columns.map((c) => c.length), 1)
  const branches = columns.some((col) => col.length > 1 && col.some((id) => t.next(id).length))
  const spacing =
    tree && branches
      ? 110
      : tree
        ? Math.max(82, Math.min(88, (height - top - 104) / Math.max(rows - 1, 1)))
        : Math.max(110, Math.min(143, (height - top - 84) / Math.max(rows - 1, 1)))
  const short = flow && height < 600
  const cardHeight = (id: string) => {
    const n = t.nodes.get(id)!
    if (flow || effectLabel(n)) return title(n).length > 11 ? 92 : short ? 68 : 74
    return guards.has(id) ? 60 : tree && !t.next(id).length ? 62 : 82
  }
  const variable = flow || [...visible].some((id) => effectLabel(t.nodes.get(id)!))
  const rowGap = branches ? 30 : short ? 15 : 20
  const extents = columns.map((col) => col.reduce((h, id) => h + cardHeight(id) + rowGap, 0) - rowGap)
  const main = Math.max(
    variable ? Math.max(...extents) + 32 : 86 + (rows - 1) * spacing,
    guards.size ? 270 : 0,
  )
  const boxes = new Map<string, Box>()
  columns.forEach((column, i) => {
    let cursor = top + (main - extents[i]) / 2
    column.forEach((id, j) => {
      const h = cardHeight(id)
      // A lone side effect reads straight across from the action that caused it.
      const cause = flow && column.length === 1 ? t.parents.get(id) : undefined
      const aligned = cause && side(cause) ? boxes.get(cause.source)?.y : undefined
      boxes.set(id, {
        id,
        x: positions[i],
        y: aligned ?? (variable ? cursor + h / 2 : top + main / 2 + (j - (column.length - 1) / 2) * spacing),
        w: widths[i],
        h,
        rank: i,
        guard: false,
      })
      cursor += h + rowGap
    })
  })
  let bottom = top + main
  for (const id of guards) {
    const i = rank.get(id)!,
      parent = boxes.get(edges.find((e) => e.target === id)!.source)!
    const h = cardHeight(id)
    const y = Math.max(
      top + main - 34,
      parent.y + 140,
      ...[...boxes.values()]
        .filter((p) => p.rank === i || p.rank === i - 1)
        .map((p) => p.y + Math.max(104, (p.h + h) / 2 + rowGap)),
    )
    boxes.set(id, { id, x: positions[i], y, w: widths[i], h, rank: i, guard: true })
    bottom = Math.max(bottom, y + h / 2 + 4)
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
      x: ((split || dy ? k : x) + end) / 2,
      y: targetY,
      width: end - (split || dy ? k : x) - 4,
    }
  })
  // Derive the highlighted route from *visible* edges; collapsed parents cannot own a merge.
  const shown = topology({ ...b, nodes: b.nodes.filter((n) => visible.has(n.id)), edges })
  return { shown, dense, boxes: [...boxes.values()], wires, width: width + margin * 2, height: bottom }
}
