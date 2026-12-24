import type { Position } from './types.js';

export const LAYOUT_X_GAP = 300;
export const LAYOUT_Y_GAP = 150;

interface LayoutNode {
  id: string;
  position?: Position;
}

interface LayoutEdge {
  source: string;
  target: string;
}

/**
 * Assigns layered left-to-right coordinates to nodes that have no explicit position.
 *
 * Layer = longest path from any source node (Kahn's algorithm). Nodes caught in a
 * cycle are placed one layer after the deepest resolved layer. Within a layer, nodes
 * keep their input order and are stacked vertically. Explicitly positioned nodes are
 * left untouched; auto-placed nodes skip any slot already occupied by one of them.
 */
export function autoLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Position> {
  const ids = nodes.map((n) => n.id);
  const known = new Set(ids);
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]));

  for (const e of edges) {
    if (!known.has(e.source) || !known.has(e.target) || e.source === e.target) continue;
    outgoing.get(e.source)!.push(e.target);
    indegree.set(e.target, indegree.get(e.target)! + 1);
  }

  const layer = new Map<string, number>();
  const queue = ids.filter((id) => indegree.get(id) === 0);
  for (const id of queue) layer.set(id, 0);

  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const next of outgoing.get(id)!) {
      layer.set(next, Math.max(layer.get(next) ?? 0, layer.get(id)! + 1));
      const remaining = indegree.get(next)! - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  const maxLayer = Math.max(-1, ...layer.values());
  for (const id of ids) {
    if (!layer.has(id) || (indegree.get(id) ?? 0) > 0) layer.set(id, maxLayer + 1);
  }

  const occupied = new Set<string>();
  for (const n of nodes) {
    if (n.position) occupied.add(slotKey(n.position));
  }

  const nextRow = new Map<number, number>();
  const result = new Map<string, Position>();
  for (const n of nodes) {
    if (n.position) {
      result.set(n.id, { x: n.position.x, y: n.position.y });
      continue;
    }
    const col = layer.get(n.id)!;
    let row = nextRow.get(col) ?? 0;
    let pos: Position = { x: col * LAYOUT_X_GAP, y: row * LAYOUT_Y_GAP };
    while (occupied.has(slotKey(pos))) {
      row += 1;
      pos = { x: col * LAYOUT_X_GAP, y: row * LAYOUT_Y_GAP };
    }
    nextRow.set(col, row + 1);
    occupied.add(slotKey(pos));
    result.set(n.id, pos);
  }
  return result;
}

function slotKey(p: Position): string {
  return `${p.x},${p.y}`;
}
