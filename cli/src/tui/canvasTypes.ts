import type { Board, Run, Snapshot, View } from './model.js';
import type { ChangeCounts } from './git.js';

export type NavDir = 'up' | 'down' | 'left' | 'right';

export type HitTarget =
  | { kind: 'node'; id: string }
  | { kind: 'run'; id: string }
  | { kind: 'phase'; index: number }
  | { kind: 'module'; board_id: string; node_id: string; index: number }
  | { kind: 'expand_spans' };

export interface HitRect {
  /** 0-based coordinates inside the rendered canvas viewport. */
  x: number;
  y: number;
  width: number;
  height: number;
  target: HitTarget;
}

export interface CanvasCard {
  id: string;
  /** World coordinates on the 2D virtual canvas. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Architectural column / tree depth rank. */
  col: number;
  row: number;
  /** Spatial neighbor IDs for ← → ↑ ↓ navigation. */
  neighbors: Partial<Record<NavDir, string>>;
}

export interface RenderedViewport {
  /** Exactly `height` lines; every line's visible displayWidth MUST be <= `width`. */
  lines: string[];
  /** Viewport-relative clickable hit rectangles (0-based x, y). */
  hits: HitRect[];
  /** Clamped scroll offsets actually used. */
  scrollX: number;
  scrollY: number;
  canScroll: { left: boolean; right: boolean; up: boolean; down: boolean };
}

export interface CanvasScene {
  view: View;
  worldWidth: number;
  worldHeight: number;
  cards: CanvasCard[];
  focusedId?: string;
  render(opts: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    color: boolean;
  }): RenderedViewport;
}

export interface ArchSceneInput {
  snapshot: Snapshot;
  board: Board;
  selectedId?: string;
  /** Uncommitted files per `board_id:node_id` (card badges ✎N / ●N). */
  changes?: ChangeCounts;
  viewportWidth: number;
  viewportHeight: number;
}

export interface JourneySceneInput {
  snapshot: Snapshot;
  board: Board;
  selectedId?: string;
  changes?: ChangeCounts;
  collapsedIds: ReadonlySet<string>;
  viewportWidth: number;
  viewportHeight: number;
}

export interface WorkSceneInput {
  snapshot: Snapshot;
  runs: Run[];
  selectedRunId?: string;
  selectedPhaseIndex: number;
  focusedId?: string;
  spansExpanded: boolean;
  viewportWidth: number;
  viewportHeight: number;
}
