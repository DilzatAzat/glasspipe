import type { BoardViewMode, Position } from './types.js';

/**
 * Fallback card positions. The web app lays boards out itself from edges and layers and
 * ignores `position`; the field is kept so older clients and boards.json stay valid. Nodes
 * that already have a position keep it; the rest get a plain grid: one column per layer
 * (or per tree depth), the first free row of that column.
 */

export const LAYOUT_X_GAP = 390;
export const LAYOUT_Y_GAP = 215;

interface LayoutNode {
  id: string;
  layer?: string | null;
  position?: Position;
}

interface LayoutEdge {
  source: string;
  target: string;
}

export function autoLayout(nodes: LayoutNode[], edges: LayoutEdge[], viewMode: BoardViewMode = 'architecture'): Map<string, Position> {
  // Column: the layer (architecture) or the depth from a root (tree), cycles cut at first visit.
  const column = new Map<string, number>();
  if (viewMode === 'tree' || !nodes.some((n) => n.layer)) {
    const targets = new Set(edges.map((e) => e.target));
    // Roots first; nodes only reachable through a cycle start a walk of their own.
    const starts = [...nodes.filter((n) => !targets.has(n.id)), ...nodes].map((n) => n.id);
    for (const start of starts) {
      if (column.has(start)) continue;
      column.set(start, 0);
      const queue = [start];
      for (let i = 0; i < queue.length; i++) {
        for (const e of edges) {
          if (e.source === queue[i] && !column.has(e.target)) {
            column.set(e.target, column.get(queue[i])! + 1);
            queue.push(e.target);
          }
        }
      }
    }
  } else {
    const layers = [...new Set(nodes.map((n) => n.layer ?? ''))];
    for (const n of nodes) column.set(n.id, layers.indexOf(n.layer ?? ''));
  }
  // Cards that already have a position keep it and occupy their grid cell, so a node added
  // later (upsert_nodes) takes the next free row of its column instead of landing on them.
  const taken = new Set<string>();
  const cell = (p: Position) => `${Math.round(p.x / LAYOUT_X_GAP)}:${Math.round(p.y / LAYOUT_Y_GAP)}`;
  for (const n of nodes) if (n.position) taken.add(cell(n.position));
  const out = new Map<string, Position>();
  for (const n of nodes) {
    if (n.position) {
      out.set(n.id, n.position);
      continue;
    }
    const col = column.get(n.id) ?? 0;
    let row = 0;
    while (taken.has(`${col}:${row}`)) row += 1;
    const pos = { x: col * LAYOUT_X_GAP, y: row * LAYOUT_Y_GAP };
    taken.add(cell(pos));
    out.set(n.id, pos);
  }
  return out;
}
