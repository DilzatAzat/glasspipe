import type { BoardViewMode, Position } from './types.js';

// Spacing for 296px-wide cards (docs/CONTRACT.md §3).
export const LAYOUT_X_GAP = 390;
export const LAYOUT_Y_GAP = 215;
export const TREE_X_STEP = 400;
export const TREE_Y_LEAF_STEP = 210;

interface LayoutNode {
  id: string;
  layer?: string | null;
  position?: Position;
}

interface LayoutEdge {
  source: string;
  target: string;
}

/** Lays out nodes without a position: tree layout for "tree" boards, layer columns otherwise. */
export function autoLayout(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  viewMode: BoardViewMode = 'architecture',
): Map<string, Position> {
  return viewMode === 'tree' ? treeLayout(nodes, edges) : architectureLayout(nodes, edges);
}

/**
 * Architecture layout: computes left-to-right coordinates for nodes without a position.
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
function architectureLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Position> {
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

function overlaps(a: Position, b: Position, xGap = LAYOUT_X_GAP, yGap = LAYOUT_Y_GAP): boolean {
  return Math.abs(a.x - b.x) < xGap && Math.abs(a.y - b.y) < yGap;
}

/**
 * Tree layout, left to right.
 *
 * 1. Roots are nodes with in-degree 0 that have at least one outgoing edge. A BFS from
 *    each root (in node order) claims every node it reaches, so a node reachable from two
 *    parents (a DAG merge) is drawn once, under the parent that reached it first.
 * 2. Depth is the X column (TREE_X_STEP). Every leaf gets its own vertical band of
 *    TREE_Y_LEAF_STEP; a parent is centred between its first and last direct child. Bands
 *    never overlap, so no two cards collide.
 * 3. Nodes not reached from any root sit on a cycle (or hang off one). Each such group is
 *    laid out the same way below the main forest, starting from its first node in input order.
 * 4. Nodes with no edges at all are placed in one row along the bottom.
 * 5. Nodes with an explicit position keep it. A subtree that would collide with one moves
 *    down as a block until it is clear, so parents stay centred.
 */
function treeLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Position> {
  const ids = nodes.map((n) => n.id);
  const known = new Set(ids);
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]));
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const linked = new Set<string>();
  for (const e of edges) {
    if (!known.has(e.source) || !known.has(e.target) || e.source === e.target) continue;
    const out = outgoing.get(e.source)!;
    if (out.includes(e.target)) continue;
    out.push(e.target);
    indegree.set(e.target, indegree.get(e.target)! + 1);
    linked.add(e.source).add(e.target);
  }

  // Spanning forest: BFS claims each node once.
  const claimed = new Set<string>();
  const children = new Map<string, string[]>(ids.map((id) => [id, []]));
  const trees: string[] = [];
  const grow = (root: string) => {
    claimed.add(root);
    trees.push(root);
    const queue = [root];
    while (queue.length > 0) {
      const id = queue.shift()!;
      for (const next of outgoing.get(id)!) {
        if (claimed.has(next)) continue;
        claimed.add(next);
        children.get(id)!.push(next);
        queue.push(next);
      }
    }
  };
  for (const id of ids) if (linked.has(id) && indegree.get(id) === 0) grow(id);
  for (const id of ids) if (linked.has(id) && !claimed.has(id)) grow(id);

  // Manually positioned cards are fixed obstacles for everything auto-placed.
  const result = new Map<string, Position>();
  const obstacles: Position[] = [];
  for (const n of nodes) {
    if (!n.position) continue;
    result.set(n.id, { x: n.position.x, y: n.position.y });
    obstacles.push(n.position);
  }
  const hits = (p: Position) => obstacles.some((o) => overlaps(o, p, TREE_X_STEP, TREE_Y_LEAF_STEP));

  // Depth-first: each leaf takes the next free band, each parent is centred on its first
  // and last direct child. If any card of a finished subtree hits an obstacle, the whole
  // subtree moves down together, so centring survives and bands stay disjoint.
  const computed = new Map<string, Position>();
  let cursor = 0;
  const place = (id: string, depth: number): string[] => {
    const x = depth * TREE_X_STEP;
    const kids = children.get(id)!;
    if (kids.length === 0) {
      let y = cursor;
      while (hits({ x, y })) y += TREE_Y_LEAF_STEP;
      computed.set(id, { x, y });
      cursor = y + TREE_Y_LEAF_STEP;
      return [id];
    }
    const members = kids.flatMap((k) => place(k, depth + 1));
    const first = computed.get(kids[0])!.y;
    const last = computed.get(kids[kids.length - 1])!.y;
    computed.set(id, { x, y: (first + last) / 2 });
    members.push(id);
    let shift = 0;
    while (members.some((m) => hits({ x: computed.get(m)!.x, y: computed.get(m)!.y + shift }))) {
      shift += TREE_Y_LEAF_STEP;
    }
    if (shift > 0) {
      for (const m of members) computed.get(m)!.y += shift;
      cursor += shift;
    }
    return members;
  };
  for (const root of trees) place(root, 0);

  // Nodes without edges: one row under everything else.
  ids
    .filter((id) => !linked.has(id))
    .forEach((id, i) => {
      const pos = { x: i * TREE_X_STEP, y: cursor };
      while (hits(pos)) pos.y += TREE_Y_LEAF_STEP;
      computed.set(id, pos);
    });

  for (const n of nodes) {
    if (!n.position) result.set(n.id, computed.get(n.id)!);
  }
  return result;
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
