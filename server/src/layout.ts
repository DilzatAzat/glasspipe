import type { Position } from './types.js';

export const LAYOUT_X_GAP = 340;
export const LAYOUT_Y_GAP = 190;

interface LayoutNode {
  id: string;
  layer?: string | null;
  position?: Position;
}

interface LayoutEdge {
  source: string;
  target: string;
}

/**
 * Computes left-to-right coordinates for nodes that have no explicit position.
 *
 * Columns:
 * - If any node has a `layer`, each distinct layer becomes one column, in the order the
 *   layers first appear in `nodes`. Nodes without a layer share one extra column at the end.
 * - Otherwise the column is the node's topological depth (longest path from a source).
 *
 * Within a column nodes keep their input order, are spaced LAYOUT_Y_GAP apart, and the
 * column is centred against the tallest one. Explicitly positioned nodes are kept as is;
 * an auto-placed node moves down until it no longer overlaps any already-placed node.
 */
export function autoLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Position> {
  const column = nodes.some((n) => n.layer) ? layerColumns(nodes) : depthColumns(nodes, edges);

  const auto = nodes.filter((n) => !n.position);
  const columnSize = new Map<number, number>();
  for (const n of auto) {
    const c = column.get(n.id)!;
    columnSize.set(c, (columnSize.get(c) ?? 0) + 1);
  }
  const tallest = Math.max(0, ...columnSize.values());

  const placed: Position[] = nodes.filter((n) => n.position).map((n) => n.position!);
  const result = new Map<string, Position>();
  for (const n of nodes) {
    if (n.position) result.set(n.id, { x: n.position.x, y: n.position.y });
  }

  const rowInColumn = new Map<number, number>();
  for (const n of auto) {
    const c = column.get(n.id)!;
    const row = rowInColumn.get(c) ?? 0;
    rowInColumn.set(c, row + 1);
    const offset = ((tallest - columnSize.get(c)!) * LAYOUT_Y_GAP) / 2;
    const pos: Position = { x: c * LAYOUT_X_GAP, y: offset + row * LAYOUT_Y_GAP };
    while (placed.some((p) => overlaps(p, pos))) pos.y += LAYOUT_Y_GAP;
    placed.push(pos);
    result.set(n.id, pos);
  }
  return result;
}

function overlaps(a: Position, b: Position): boolean {
  return Math.abs(a.x - b.x) < LAYOUT_X_GAP && Math.abs(a.y - b.y) < LAYOUT_Y_GAP;
}

function layerColumns(nodes: LayoutNode[]): Map<string, number> {
  const order = new Map<string, number>();
  for (const n of nodes) {
    if (n.layer && !order.has(n.layer)) order.set(n.layer, order.size);
  }
  const unlayered = order.size;
  return new Map(nodes.map((n) => [n.id, n.layer ? order.get(n.layer)! : unlayered]));
}

/** Longest-path depth via Kahn's algorithm; nodes on a cycle go one column past the deepest. */
function depthColumns(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, number> {
  const ids = nodes.map((n) => n.id);
  const known = new Set(ids);
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]));

  for (const e of edges) {
    if (!known.has(e.source) || !known.has(e.target) || e.source === e.target) continue;
    outgoing.get(e.source)!.push(e.target);
    indegree.set(e.target, indegree.get(e.target)! + 1);
  }

  const depth = new Map<string, number>();
  const queue = ids.filter((id) => indegree.get(id) === 0);
  for (const id of queue) depth.set(id, 0);

  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const next of outgoing.get(id)!) {
      depth.set(next, Math.max(depth.get(next) ?? 0, depth.get(id)! + 1));
      const remaining = indegree.get(next)! - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  const deepest = Math.max(-1, ...depth.values());
  for (const id of ids) {
    if (!depth.has(id) || indegree.get(id)! > 0) depth.set(id, deepest + 1);
  }
  return depth;
}
