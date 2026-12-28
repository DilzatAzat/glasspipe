import type {
  ArchSceneInput,
  CanvasCard,
  CanvasScene,
  JourneySceneInput,
  NavDir,
  WorkSceneInput,
} from './canvasTypes.js';
import { truncateWidth } from './width.js';

// Temporary typed stub frozen on main so v14-tui-shell compiles independently;
// replaced in full by v14-tui-canvas (cli/src/tui/canvas.ts + layout.ts).
function emptyScene(view: CanvasScene['view'], ids: string[], focusedId?: string): CanvasScene {
  const cards: CanvasCard[] = ids.map((id, row) => ({
    id,
    x: 0,
    y: row * 3,
    width: 18,
    height: 3,
    col: 0,
    row,
    neighbors: {
      ...(row > 0 ? { up: ids[row - 1] } : {}),
      ...(row + 1 < ids.length ? { down: ids[row + 1] } : {}),
    },
  }));
  const worldHeight = Math.max(1, cards.length * 3);
  return {
    view,
    worldWidth: 20,
    worldHeight,
    cards,
    focusedId: focusedId ?? ids[0],
    render({ width, height, scrollX, scrollY }) {
      const clampedX = Math.max(0, Math.min(scrollX, Math.max(0, 20 - width)));
      const clampedY = Math.max(0, Math.min(scrollY, Math.max(0, worldHeight - height)));
      const lines = Array.from({ length: Math.max(0, height) }, (_, i) => {
        const card = cards[Math.floor((i + clampedY) / 3)];
        const label = card && (i + clampedY) % 3 === 1 ? `│ ${card.id} │` : '';
        return truncateWidth(label, Math.max(0, width));
      });
      const hits = cards
        .map((c) => ({ x: c.x - clampedX, y: c.y - clampedY, width: c.width, height: c.height, target: { kind: 'node' as const, id: c.id } }))
        .filter((h) => h.y + h.height > 0 && h.y < height && h.x + h.width > 0 && h.x < width);
      return {
        lines,
        hits,
        scrollX: clampedX,
        scrollY: clampedY,
        canScroll: {
          left: clampedX > 0,
          right: clampedX + width < 20,
          up: clampedY > 0,
          down: clampedY + height < worldHeight,
        },
      };
    },
  };
}

export function buildArchScene(input: ArchSceneInput): CanvasScene {
  return emptyScene(
    'arch',
    input.board.nodes.map((n) => n.id),
    input.selectedId,
  );
}

export function buildJourneyScene(input: JourneySceneInput): CanvasScene {
  return emptyScene(
    'journey',
    input.board.nodes.map((n) => n.id),
    input.selectedId,
  );
}

export function buildWorkScene(input: WorkSceneInput): CanvasScene {
  const run = input.runs.find((r) => r.id === input.selectedRunId) ?? input.runs[0];
  const ids = (run?.phases ?? []).map((_, i) => `phase:${i}`);
  return emptyScene('work', ids, input.focusedId);
}

export function focusScroll(
  scene: CanvasScene,
  width: number,
  height: number,
  prevX: number,
  prevY: number,
): { scrollX: number; scrollY: number } {
  const maxX = Math.max(0, scene.worldWidth - width);
  const maxY = Math.max(0, scene.worldHeight - height);
  let scrollX = Math.max(0, Math.min(prevX, maxX));
  let scrollY = Math.max(0, Math.min(prevY, maxY));
  const card = scene.cards.find((c) => c.id === scene.focusedId);
  if (!card) return { scrollX, scrollY };
  const marginX = Math.min(4, Math.floor(width / 6));
  const marginY = Math.min(2, Math.floor(height / 4));
  if (card.x < scrollX + marginX) scrollX = Math.max(0, card.x - marginX);
  else if (card.x + card.width > scrollX + width - marginX)
    scrollX = Math.min(maxX, card.x + card.width - width + marginX);
  if (card.y < scrollY + marginY) scrollY = Math.max(0, card.y - marginY);
  else if (card.y + card.height > scrollY + height - marginY)
    scrollY = Math.min(maxY, card.y + card.height - height + marginY);
  return { scrollX, scrollY };
}

export function neighborOf(scene: CanvasScene, id: string | undefined, dir: NavDir): string | undefined {
  if (!id) return scene.cards[0]?.id;
  return scene.cards.find((c) => c.id === id)?.neighbors[dir];
}
