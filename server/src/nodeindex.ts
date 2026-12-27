import { effectiveAnchors } from './anchors.js';
import { covers } from './paths.js';
import { boardDimension, type PipelineBoard } from './types.js';

/**
 * Which map nodes a repo-relative file belongs to. One index serves both the run step
 * linker (runs.ts) and the macro view (macro.ts), so a file always lands on the same node.
 *
 * - `lookup(file)`: nodes whose anchors cover the file, the most specific anchor per board.
 * - `best(files)`: the single best node for a set of files (step auto-link).
 * - `nearest(file)`: when no anchor covers the file, the nodes whose anchors share the
 *   deepest directory with it (e.g. server/src/macro.ts -> a node anchored in server/src/).
 */

interface Entry {
  board: PipelineBoard;
  nodeId: string;
  nodeIndex: number;
  anchorCount: number;
  path: string;
  depth: number;
  journey: boolean;
}

export type NodeHit = [PipelineBoard, string];

/** Directory fallback is only trusted when at most this many nodes per board share the directory. */
const NEAREST_MAX = 3;

function depthOf(p: string): number {
  return p.replace(/\/+$/, '').split('/').length;
}

/** Number of leading directory segments `file` shares with `anchor` (file name excluded). */
function sharedDirs(anchor: string, file: string): number {
  const a = anchor.replace(/\/+$/, '').split('/');
  const f = file.split('/').slice(0, -1);
  let n = 0;
  while (n < a.length && n < f.length && a[n] === f[n]) n += 1;
  return n;
}

export class NodeIndex {
  private readonly entries: Entry[] = [];
  private readonly lookups = new Map<string, NodeHit[]>();
  private readonly nearests = new Map<string, NodeHit[]>();

  constructor(boards: Readonly<Record<string, PipelineBoard>>) {
    for (const board of Object.values(boards).sort((a, b) => a.board_id.localeCompare(b.board_id))) {
      const journey = boardDimension(board) === 'journey';
      (board.nodes ?? []).forEach((node, nodeIndex) => {
        const anchors = effectiveAnchors(node);
        for (const a of anchors) {
          this.entries.push({ board, nodeId: node.id, nodeIndex, anchorCount: anchors.length, path: a.path, depth: depthOf(a.path), journey });
        }
      });
    }
  }

  get empty(): boolean {
    return this.entries.length === 0;
  }

  /** Nodes covering `file`; per board only the deepest matching anchors. */
  lookup(file: string): NodeHit[] {
    let hit = this.lookups.get(file);
    if (!hit) {
      hit = this.mostSpecific(this.entries.filter((e) => covers(e.path, file)), (e) => e.depth);
      this.lookups.set(file, hit);
    }
    return hit;
  }

  /**
   * Fallback for a file no anchor covers: per board, the nodes whose anchors share the most
   * leading directories with it. Only used when that narrows things down: a board where more
   * than NEAREST_MAX nodes tie (e.g. every node lives under src/) contributes nothing, so one
   * unmapped file never lights up the whole map. A file at the repository root matches nothing.
   */
  nearest(file: string): NodeHit[] {
    let hit = this.nearests.get(file);
    if (!hit) {
      const scored = this.entries.map((e) => ({ e, n: sharedDirs(e.path, file) })).filter((x) => x.n > 0);
      const best = new Map<string, number>();
      for (const { e, n } of scored) best.set(e.board.board_id, Math.max(best.get(e.board.board_id) ?? 0, n));
      const all = this.mostSpecific(scored.filter(({ e, n }) => n === best.get(e.board.board_id)).map(({ e }) => e), () => 0);
      const perBoard = new Map<string, number>();
      for (const [b] of all) perBoard.set(b.board_id, (perBoard.get(b.board_id) ?? 0) + 1);
      hit = all.filter(([b]) => perBoard.get(b.board_id)! <= NEAREST_MAX);
      this.nearests.set(file, hit);
    }
    return hit;
  }

  /**
   * The single node that best explains `files`, compared left to right: more files covered,
   * more exact file anchors, deeper matching anchors, journey before architecture, fewer
   * anchors, then board id and node order, so the same input always picks the same node.
   */
  best(files: string[]): { board_id: string; node_id: string } | null {
    if (files.length === 0) return null;
    const byNode = new Map<string, { e: Entry; hits: number; exact: number; depth: number }>();
    for (const f of files) {
      const perNode = new Map<string, { e: Entry; exact: boolean; depth: number }>();
      for (const e of this.entries) {
        if (!covers(e.path, f)) continue;
        const key = `${e.board.board_id}:${e.nodeId}`;
        const prev = perNode.get(key);
        perNode.set(key, { e, exact: (prev?.exact ?? false) || e.path === f, depth: Math.max(prev?.depth ?? 0, e.depth) });
      }
      for (const [key, v] of perNode) {
        const acc = byNode.get(key) ?? { e: v.e, hits: 0, exact: 0, depth: 0 };
        acc.hits += 1;
        if (v.exact) acc.exact += 1;
        acc.depth += v.depth;
        byNode.set(key, acc);
      }
    }
    // Visit candidates in index order (boards by id, then node order); a later node wins only
    // when strictly better, so full ties go to the earlier board and node.
    const greater = (x: number[], y: number[]) => {
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
      return false;
    };
    const ordered = [...byNode.values()].sort(
      (a, b) => a.e.board.board_id.localeCompare(b.e.board.board_id) || a.e.nodeIndex - b.e.nodeIndex,
    );
    let winner: { key: number[]; board_id: string; node_id: string } | null = null;
    for (const v of ordered) {
      const key = [v.hits, v.exact, v.depth, v.e.journey ? 1 : 0, -v.e.anchorCount, -v.e.nodeIndex];
      if (!winner || greater(key, winner.key)) winner = { key, board_id: v.e.board.board_id, node_id: v.e.nodeId };
    }
    return winner ? { board_id: winner.board_id, node_id: winner.node_id } : null;
  }

  /** Per board, entries with the highest `score`, deduplicated by node, in index order. */
  private mostSpecific(list: Entry[], score: (e: Entry) => number): NodeHit[] {
    const top = new Map<string, number>();
    for (const e of list) top.set(e.board.board_id, Math.max(top.get(e.board.board_id) ?? -Infinity, score(e)));
    const seen = new Set<string>();
    const out: NodeHit[] = [];
    for (const e of list) {
      if (score(e) !== top.get(e.board.board_id)) continue;
      const key = `${e.board.board_id}:${e.nodeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([e.board, e.nodeId]);
    }
    return out;
  }
}
