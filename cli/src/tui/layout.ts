import type {
  ArchSceneInput,
  CanvasCard,
  CanvasScene,
  HitRect,
  HitTarget,
  JourneySceneInput,
  NavDir,
  RenderedViewport,
  WorkSceneInput,
} from './canvasTypes.js';
import { CellBuffer, drawBox, fitText, glyphFor, textWidth, type BoxStyle, type Tone } from './canvas.js';
import type { Board, Run, Snapshot, Step, View } from './model.js';

/**
 * 2D spatial layouts for the terminal canvas (docs/CONTRACT.md §8.4).
 *
 * Each builder lays cards out on a virtual world, routes orthogonal connectors between
 * them, paints everything once into a CellBuffer and returns a scene whose `render()`
 * only clips that picture to the viewport. The primary target is tmux Layout A, a wide
 * bottom strip of about 120–180 × 16–22 cells; narrower panes scroll or stack.
 */

type Point = [number, number];
type Badge = { text: string; tone: Tone };
type WorldHit = { x: number; y: number; width: number; height: number; target: HitTarget };

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// ---- Scene plumbing -----------------------------------------------------------------------------

function makeScene(
  view: View,
  buf: CellBuffer,
  cards: CanvasCard[],
  hits: WorldHit[],
  focusedId: string | undefined,
): CanvasScene {
  return {
    view,
    worldWidth: buf.width,
    worldHeight: buf.height,
    cards,
    focusedId,
    render(opts): RenderedViewport {
      const width = Math.max(0, Math.floor(opts.width));
      const height = Math.max(0, Math.floor(opts.height));
      const scrollX = clamp(Math.floor(opts.scrollX) || 0, 0, Math.max(0, buf.width - width));
      const scrollY = clamp(Math.floor(opts.scrollY) || 0, 0, Math.max(0, buf.height - height));
      const lines = buf.render({ width, height, scrollX, scrollY, color: opts.color });
      const visible: HitRect[] = [];
      for (const h of hits) {
        const x0 = Math.max(h.x - scrollX, 0);
        const y0 = Math.max(h.y - scrollY, 0);
        const x1 = Math.min(h.x + h.width - scrollX, width);
        const y1 = Math.min(h.y + h.height - scrollY, height);
        if (x1 > x0 && y1 > y0) visible.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0, target: h.target });
      }
      return {
        lines,
        hits: visible,
        scrollX,
        scrollY,
        canScroll: {
          left: scrollX > 0,
          right: scrollX + width < buf.width,
          up: scrollY > 0,
          down: scrollY + height < buf.height,
        },
      };
    },
  };
}

function messageScene(view: View, width: number, height: number, message: string, hint?: string) {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const buf = new CellBuffer(w, h);
  const lines = hint ? [message, hint] : [message];
  const top = Math.max(0, Math.floor((h - lines.length) / 2));
  lines.forEach((text, i) => {
    const t = fitText(text, w);
    buf.text(Math.max(0, Math.floor((w - textWidth(t)) / 2)), top + i, t, i ? 'muted' : 'title');
  });
  return makeScene(view, buf, [], [], undefined);
}

// ---- Card content -------------------------------------------------------------------------------

const label = (n: Step) => (n.short_title || n.title || n.id).trim();
const subtitle = (n: Step) => n.spec?.responsibility || n.detail?.summary || n.trigger || n.outcome || '';

function nodeBadges(s: Snapshot, board: Board, n: Step): Badge[] {
  const key = `${board.board_id}:${n.id}`;
  const out: Badge[] = [];
  if (n.child_board_id) {
    const child = s.boards[n.child_board_id];
    out.push({ text: child ? `+${child.nodes.length}` : '+', tone: 'drill' });
  }
  if (s.requests.some((r) => r.board_id === board.board_id && r.node_id === n.id && r.state === 'review'))
    out.push({ text: '●待审', tone: 'badge' });
  const live = s.live_activity?.node_matches?.[key];
  if (live?.is_actively_touched || live?.dirty_files?.length) out.push({ text: '⚡AI', tone: 'badge' });
  if (n.planned || s.node_freshness?.[key]?.state === 'planned') out.push({ text: '规划', tone: 'planned' });
  return out;
}

const badgesWidth = (badges: Badge[]) =>
  badges.reduce((n, b, i) => n + textWidth(b.text) + (i ? 1 : 0), 0);

interface CardPaint {
  x: number;
  y: number;
  w: number;
  h: number;
  style: BoxStyle;
  border: Tone;
  marker?: Badge;
  text: string;
  textTone?: Tone;
  badges: Badge[];
  sub?: string;
}

/** Box + one-line title (marker, label, right-aligned badges) + optional muted subtitle. */
function paintCard(buf: CellBuffer, c: CardPaint) {
  drawBox(buf, c.x, c.y, c.w, c.h, c.style, c.border);
  const inner = c.w - 4;
  if (inner < 1) return;
  let x = c.x + 2;
  let room = inner;
  if (c.marker) {
    const used = buf.text(x, c.y + 1, c.marker.text, c.marker.tone, room);
    x += used + 1;
    room -= used + 1;
  }
  let badges = [...c.badges];
  const fits = () => textWidth(c.text) + (badges.length ? 1 + badgesWidth(badges) : 0) <= room;
  // Badges move to the second row on tall cards, otherwise the least important drop first.
  let badgeRow = c.y + 1;
  if (!fits() && c.h >= 4 && badges.length) badgeRow = c.y + 2;
  else while (!fits() && badges.length && textWidth(c.text) + 1 + badgesWidth(badges) > room && room - badgesWidth(badges) - 1 < 4)
    badges = badges.slice(0, -1);
  const reserve = badgeRow === c.y + 1 && badges.length ? badgesWidth(badges) + 1 : 0;
  if (room > 0) buf.text(x, c.y + 1, fitText(c.text, Math.max(1, room - reserve)), c.textTone, room - reserve);
  if (badges.length) {
    const bw = badgesWidth(badges);
    let bx = badgeRow === c.y + 1 ? c.x + c.w - 2 - bw : c.x + 2;
    for (const b of badges) {
      bx += buf.text(bx, badgeRow, b.text, b.tone, c.x + c.w - 2 - bx) + 1;
    }
  }
  if (c.h >= 4 && c.sub && badgeRow !== c.y + 2) buf.text(c.x + 2, c.y + 2, fitText(c.sub, inner), 'muted', inner);
}

// ---- Connector routing --------------------------------------------------------------------------

interface Route {
  points: Point[];
  dashed: boolean;
  active: boolean;
  label?: string;
  /** Arrow direction when the route is a single cell. */
  head?: 'r' | 'l' | 'u' | 'd';
}

function rasterize(points: Point[]): Point[] {
  const cells: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    if (!i) {
      cells.push([x, y]);
      continue;
    }
    const [px, py] = points[i - 1];
    const dx = Math.sign(x - px),
      dy = Math.sign(y - py);
    let cx = px,
      cy = py;
    while (cx !== x || cy !== y) {
      if (cx !== x) cx += dx;
      else cy += dy;
      cells.push([cx, cy]);
    }
  }
  return cells;
}

const dirOf = (a: Point, b: Point) => (b[0] > a[0] ? 'r' : b[0] < a[0] ? 'l' : b[1] > a[1] ? 'd' : 'u');
const opposite: Record<string, string> = { r: 'l', l: 'r', u: 'd', d: 'u' };
const ARROW: Record<string, string> = { r: '▶', l: '◀', d: '▼', u: '▲' };

function paintRoute(buf: CellBuffer, route: Route) {
  const cells = rasterize(route.points);
  const tone: Tone = route.active ? 'edgeActive' : 'edge';
  if (cells.length === 1) {
    buf.put(cells[0][0], cells[0][1], ARROW[route.head ?? 'r'], tone, 1);
    return;
  }
  for (let i = 0; i < cells.length - 1; i++) {
    let arms = dirOf(cells[i], cells[i + 1]);
    // The first cell continues the line out of the card it leaves.
    arms += i ? dirOf(cells[i], cells[i - 1]) : opposite[arms];
    buf.line(cells[i][0], cells[i][1], glyphFor(arms, route.dashed), tone);
  }
  const last = cells[cells.length - 1];
  buf.put(last[0], last[1], ARROW[dirOf(cells[cells.length - 2], last)], tone, 1);
}

/** Writes the edge label on the longest straight horizontal run that is still a plain line. */
function paintLabel(buf: CellBuffer, route: Route) {
  if (!route.label?.trim()) return;
  let best: { x: number; y: number; len: number } | undefined;
  for (let i = 1; i < route.points.length; i++) {
    const [ax, ay] = route.points[i - 1];
    const [bx, by] = route.points[i];
    if (ay !== by) continue;
    // Keep one plain cell at each end so the label never touches a corner or the arrow.
    const x0 = Math.min(ax, bx) + 1,
      x1 = Math.max(ax, bx) - 1;
    const len = x1 - x0;
    if (!best || len > best.len) best = { x: x0, y: ay, len };
  }
  if (!best || best.len < 4) return;
  const full = route.label.trim();
  let text = fitText(full, best.len - 2);
  if (text !== full) {
    // A cut label must keep at least three cells of real text, without a dangling space.
    const kept = text.slice(0, -1).trimEnd();
    if (textWidth(kept) < 3) return;
    text = kept + '…';
  }
  const w = textWidth(text);
  if (w < 2) return;
  const start = best.x + Math.floor((best.len - w) / 2);
  for (let i = -1; i <= w; i++) {
    const ch = buf.get(start + i, best.y);
    if (ch !== '─' && ch !== '┄') return;
  }
  buf.text(start, best.y, text, route.active ? 'labelActive' : 'label');
}

function paintRoutes(buf: CellBuffer, routes: Route[]) {
  // Dim edges first so highlighted ones win at shared trunks and junctions.
  const ordered = [...routes.filter((r) => !r.active), ...routes.filter((r) => r.active)];
  for (const r of ordered) paintRoute(buf, r);
  for (const r of ordered) paintLabel(buf, r);
}

const extent = (routes: Route[]) =>
  routes.reduce(
    (m, r) => {
      for (const [x, y] of r.points) {
        m.w = Math.max(m.w, x + 1);
        m.h = Math.max(m.h, y + 1);
      }
      return m;
    },
    { w: 0, h: 0 },
  );

// ---- Spatial neighbors --------------------------------------------------------------------------

const centerX = (c: CanvasCard) => c.x + c.width / 2;
const centerY = (c: CanvasCard) => c.y + c.height / 2;

/** Nearest card strictly in direction `dir`, weighting off-axis distance more heavily. */
function nearest(cards: CanvasCard[], from: CanvasCard, dir: NavDir, pool = cards) {
  let best: CanvasCard | undefined,
    score = Infinity;
  for (const c of pool) {
    if (c === from) continue;
    let along: number, across: number;
    if (dir === 'right') {
      if (c.x < from.x + from.width) continue;
      along = c.x - (from.x + from.width);
      across = Math.abs(centerY(c) - centerY(from));
    } else if (dir === 'left') {
      if (c.x + c.width > from.x) continue;
      along = from.x - (c.x + c.width);
      across = Math.abs(centerY(c) - centerY(from));
    } else if (dir === 'down') {
      if (c.y < from.y + from.height) continue;
      along = c.y - (from.y + from.height);
      across = Math.abs(centerX(c) - centerX(from));
    } else {
      if (c.y + c.height > from.y) continue;
      along = from.y - (c.y + c.height);
      across = Math.abs(centerX(c) - centerX(from));
    }
    const s = along + across * 3;
    if (s < score) {
      score = s;
      best = c;
    }
  }
  return best;
}

function fillSpatial(cards: CanvasCard[]) {
  for (const c of cards)
    for (const dir of ['left', 'right', 'up', 'down'] as const) {
      if (c.neighbors[dir]) continue;
      const n = nearest(cards, c, dir);
      if (n) c.neighbors[dir] = n.id;
    }
}

// ---- Architecture -------------------------------------------------------------------------------

/** Longest-path rank from the sources; cycles are cut where they are first met. */
function ranks(nodes: Step[], edges: Board['edges']) {
  const incoming = new Map<string, string[]>();
  for (const e of edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const rank = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let r = 0;
    for (const src of incoming.get(id) ?? []) r = Math.max(r, rank(src) + 1);
    visiting.delete(id);
    memo.set(id, r);
    return r;
  };
  for (const n of nodes) rank(n.id);
  return memo;
}

export function buildArchScene(input: ArchSceneInput): CanvasScene {
  const { snapshot: s, board } = input;
  const VW = Math.max(1, input.viewportWidth);
  const VH = Math.max(1, input.viewportHeight);
  const nodes = board.nodes;
  if (!nodes.length) return messageScene('arch', VW, VH, '这张图还没有模块', '在 AI 对话里请它用 Glasspipe 画出系统架构');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = board.edges.filter((e) => byId.has(e.source) && byId.has(e.target) && e.source !== e.target);
  const rank = ranks(nodes, edges);

  // Columns: one per layer (rank fallback), ordered by where their modules sit in the flow.
  const groups = new Map<string, { title?: string; nodes: Step[]; first: number }>();
  nodes.forEach((n, i) => {
    const layer = n.layer?.trim();
    const key = layer ? `layer:${layer}` : `rank:${rank.get(n.id) ?? 0}`;
    const g = groups.get(key) ?? { title: layer || undefined, nodes: [], first: i };
    g.nodes.push(n);
    groups.set(key, g);
  });
  const mean = (g: { nodes: Step[] }) => g.nodes.reduce((t, n) => t + (rank.get(n.id) ?? 0), 0) / g.nodes.length;
  const columns = [...groups.values()].sort((a, b) => mean(a) - mean(b) || a.first - b.first);
  const colOf = new Map<string, number>();
  columns.forEach((c, i) => c.nodes.forEach((n) => colOf.set(n.id, i)));

  // Order cards inside each column by the barycenter of their neighbours in the adjacent
  // column (a few sweeps right then left), which removes most avoidable crossings.
  const order = new Map<string, number>();
  columns.forEach((col) => col.nodes.forEach((n, i) => order.set(n.id, i)));
  const sweep = (ci: number, side: -1 | 1) => {
    const col = columns[ci];
    const keyed = col.nodes.map((n, i) => {
      const peers =
        side < 0
          ? edges.filter((e) => e.target === n.id && colOf.get(e.source) === ci - 1).map((e) => e.source)
          : edges.filter((e) => e.source === n.id && colOf.get(e.target) === ci + 1).map((e) => e.target);
      const ks = peers.map((id) => order.get(id)!);
      return { n, k: ks.length ? ks.reduce((a, b) => a + b, 0) / ks.length : i, i };
    });
    keyed.sort((a, b) => a.k - b.k || a.i - b.i);
    col.nodes = keyed.map((x) => x.n);
    col.nodes.forEach((n, i) => order.set(n.id, i));
  };
  for (let pass = 0; pass < 4; pass++) {
    if (pass % 2) for (let ci = columns.length - 2; ci >= 0; ci--) sweep(ci, 1);
    else for (let ci = 1; ci < columns.length; ci++) sweep(ci, -1);
  }

  // Sizes: generous gaps (room for edge labels) on the wide strip, tighter when narrow.
  const content = (n: Step) => {
    const b = nodeBadges(s, board, n);
    return textWidth(label(n)) + (b.length ? 1 + badgesWidth(b) : 0);
  };
  const widths = columns.map((c) =>
    clamp(Math.max(...c.nodes.map(content), textWidth(c.title ?? '')) + 4, 12, 26),
  );
  let gap = 14;
  const total = () => widths.reduce((a, b) => a + b, 0) + gap * (columns.length - 1);
  for (const g of [12, 10, 8, 7]) if (total() > VW) gap = g;
  while (total() > VW && widths.some((w) => w > 12)) widths[widths.indexOf(Math.max(...widths))]--;
  const tallest = Math.max(...columns.map((c) => c.nodes.length));
  const cardH = 1 + tallest * 4 + (tallest - 1) <= VH ? 4 : 3;
  const vgap = 1;
  const top = 1;
  const colX: number[] = [];
  columns.forEach((_, i) => colX.push(i ? colX[i - 1] + widths[i - 1] + gap : 0));
  const stackH = (n: number) => n * cardH + (n - 1) * vgap;

  const cards: CanvasCard[] = [];
  const cardOf = new Map<string, CanvasCard>();
  columns.forEach((col, ci) => {
    const offset = Math.floor((stackH(tallest) - stackH(col.nodes.length)) / 2);
    col.nodes.forEach((n, ri) => {
      const card: CanvasCard = {
        id: n.id,
        x: colX[ci],
        y: top + offset + ri * (cardH + vgap),
        width: widths[ci],
        height: cardH,
        col: ci,
        row: ri,
        neighbors: {},
      };
      cards.push(card);
      cardOf.set(n.id, card);
    });
  });
  const selected = input.selectedId && cardOf.has(input.selectedId) ? input.selectedId : columns[0].nodes[0].id;

  // Forward edges into the same card share one channel just left of it (a fan-in trunk).
  const channelIndex = new Map<string, number>();
  columns.forEach((col, ci) => {
    let k = 0;
    for (const n of col.nodes)
      if (edges.some((e) => e.target === n.id && (colOf.get(e.source) ?? 0) < ci)) channelIndex.set(n.id, k++);
  });
  const cardRows = (ci: number) =>
    cards.filter((c) => c.col === ci).map((c) => [c.y, c.y + c.height - 1] as const);
  const bottom = Math.max(...cards.map((c) => c.y + c.height));
  const free = (y: number, from: number, to: number) => {
    for (let ci = from; ci <= to; ci++) if (cardRows(ci).some(([a, b]) => y >= a && y <= b)) return false;
    return true;
  };
  let backLane = 0,
    loop = 0;
  const routes: Route[] = edges.map((e) => {
    const S = cardOf.get(e.source)!,
      T = cardOf.get(e.target)!;
    const route: Route = {
      points: [],
      dashed: e.kind === 'deploy' || e.kind === 'guard',
      active: e.source === selected || e.target === selected,
      label: e.label,
    };
    const sy = S.y + 1,
      ty = T.y + 1;
    if (S.col < T.col) {
      const room = Math.max(0, gap - 5);
      const chan = T.x - 3 - Math.min(channelIndex.get(T.id) ?? 0, room);
      if (T.col - S.col === 1 || free(sy, S.col + 1, T.col - 1)) {
        route.points = [[S.x + S.width, sy], [chan, sy], [chan, ty], [T.x - 1, ty]];
      } else {
        // Skip a column through the nearest row with no cards in the columns crossed.
        let lane = bottom;
        for (let d = 1; d < bottom; d++) {
          if (sy - d >= top + 1 && free(sy - d, S.col + 1, T.col - 1)) {
            lane = sy - d;
            break;
          }
          if (sy + d < bottom && free(sy + d, S.col + 1, T.col - 1)) {
            lane = sy + d;
            break;
          }
        }
        const c1 = S.x + S.width + 1;
        route.points = [[S.x + S.width, sy], [c1, sy], [c1, lane], [chan, lane], [chan, ty], [T.x - 1, ty]];
      }
    } else if (S.col === T.col) {
      const between = cards.some(
        (c) => c.col === S.col && c !== S && c !== T && c.y > Math.min(S.y, T.y) && c.y < Math.max(S.y, T.y),
      );
      const cx = S.x + Math.floor(S.width / 2);
      if (!between && T.y > S.y) {
        route.points = [[cx, T.y - 1]];
        route.head = 'd';
      } else if (!between) {
        route.points = [[cx, S.y - 1]];
        route.head = 'u';
      } else {
        const rx = S.x + S.width + 2 + loop++ % 3;
        route.points = [[S.x + S.width, sy], [rx, sy], [rx, ty], [T.x + T.width, ty]];
      }
    } else {
      // Backward edge: drop below every card, run left, rise into the source of the flow.
      const by = bottom + backLane++;
      const sx = S.x + Math.floor(S.width / 2),
        tx = T.x + Math.floor(T.width / 2);
      route.points = [[sx, S.y + S.height], [sx, by], [tx, by], [tx, T.y + T.height]];
    }
    return route;
  });

  const ext = extent(routes);
  const worldW = Math.max(VW, ...cards.map((c) => c.x + c.width), ext.w);
  const worldH = Math.max(...cards.map((c) => c.y + c.height), ext.h);
  const buf = new CellBuffer(worldW, worldH);
  paintRoutes(buf, routes);
  columns.forEach((col, ci) => {
    if (col.title) buf.text(colX[ci], 0, fitText(col.title, widths[ci] + gap - 2), 'muted', widths[ci] + gap - 2);
  });
  for (const card of cards) {
    const n = byId.get(card.id)!;
    const isSel = card.id === selected;
    const planned = n.planned || s.node_freshness?.[`${board.board_id}:${n.id}`]?.state === 'planned';
    paintCard(buf, {
      x: card.x,
      y: card.y,
      w: card.width,
      h: card.height,
      style: isSel ? 'bold' : planned ? 'dashed' : 'round',
      border: isSel ? 'selected' : planned ? 'planned' : 'border',
      text: label(n),
      textTone: isSel ? 'title' : undefined,
      badges: nodeBadges(s, board, n),
      sub: subtitle(n),
    });
  }

  // Neighbors: ↑/↓ inside the column; →/← prefer the cards this one connects to.
  const byCol = columns.map((_, ci) => cards.filter((c) => c.col === ci).sort((a, b) => a.y - b.y));
  for (const card of cards) {
    const col = byCol[card.col];
    const i = col.indexOf(card);
    if (i > 0) card.neighbors.up = col[i - 1].id;
    if (i + 1 < col.length) card.neighbors.down = col[i + 1].id;
    const pick = (ids: string[], dir: 1 | -1) => {
      const cands = ids.map((id) => cardOf.get(id)!).filter((c) => (c.col - card.col) * dir > 0);
      cands.sort(
        (a, b) =>
          Math.abs(a.col - card.col) - Math.abs(b.col - card.col) ||
          Math.abs(centerY(a) - centerY(card)) - Math.abs(centerY(b) - centerY(card)),
      );
      return cands[0];
    };
    const right =
      pick(edges.filter((e) => e.source === card.id).map((e) => e.target), 1) ??
      nearest(cards, card, 'right', byCol.slice(card.col + 1).find((c) => c.length) ?? []);
    const left =
      pick(edges.filter((e) => e.target === card.id).map((e) => e.source), -1) ??
      nearest(cards, card, 'left', [...byCol.slice(0, card.col)].reverse().find((c) => c.length) ?? []);
    if (right) card.neighbors.right = right.id;
    if (left) card.neighbors.left = left.id;
  }
  const hits = cards.map((c) => ({ x: c.x, y: c.y, width: c.width, height: c.height, target: { kind: 'node' as const, id: c.id } }));
  return makeScene('arch', buf, cards, hits, selected);
}

// ---- Journey ------------------------------------------------------------------------------------

function journeyMarker(n: Step): Badge | undefined {
  if (n.kind === 'outcome') return { text: '✓', tone: 'ok' };
  if (n.kind === 'error') return { text: '!', tone: 'error' };
  if (n.kind === 'branch') return { text: '◇', tone: 'branch' };
  return undefined;
}

function effectBadge(n: Step): Badge | undefined {
  if (n.state_effect === 'return') return { text: n.return_target ? `↺ ${n.return_target}` : '↺', tone: 'muted' };
  if (n.state_effect === 'inline') return { text: '⟳', tone: 'muted' };
  if (n.state_effect === 'silent') return { text: '◌', tone: 'muted' };
  return undefined;
}

interface TreeNode {
  node: Step;
  depth: number;
  children: { tree: TreeNode; label?: string; guard: boolean }[];
  hidden: number;
  parent?: TreeNode;
  slot: number;
  card?: CanvasCard;
}

export function buildJourneyScene(input: JourneySceneInput): CanvasScene {
  const { snapshot: s, board } = input;
  const VW = Math.max(1, input.viewportWidth);
  const VH = Math.max(1, input.viewportHeight);
  const nodes = board.nodes;
  if (!nodes.length) return messageScene('journey', VW, VH, '这张图还没有步骤', '在 AI 对话里请它用 Glasspipe 画出用户全流程');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = board.edges.filter((e) => byId.has(e.source) && byId.has(e.target) && e.source !== e.target);
  const collapsed = (n: Step) =>
    input.collapsedIds.has(n.id) || input.collapsedIds.has(`${board.board_id}:${n.id}`);

  // Tree: normal edges first, guard bypasses after them; each node is placed once.
  const out = new Map<string, Board['edges']>();
  for (const e of edges) out.set(e.source, [...(out.get(e.source) ?? []), e]);
  for (const [k, list] of out)
    out.set(k, [...list.filter((e) => e.kind !== 'guard'), ...list.filter((e) => e.kind === 'guard')]);
  const hasIncoming = new Set(edges.map((e) => e.target));
  const placed = new Set<string>();
  const countAll = (id: string, seen = new Set<string>()): number => {
    let n = 0;
    for (const e of out.get(id) ?? []) {
      if (seen.has(e.target) || placed.has(e.target)) continue;
      seen.add(e.target);
      n += 1 + countAll(e.target, seen);
    }
    return n;
  };
  const build = (node: Step, depth: number, parent?: TreeNode): TreeNode => {
    placed.add(node.id);
    const t: TreeNode = { node, depth, children: [], hidden: 0, parent, slot: 0 };
    if (collapsed(node)) {
      t.hidden = countAll(node.id);
      // Hidden descendants stay out of the orphan pass below.
      const mark = (id: string) => {
        for (const e of out.get(id) ?? [])
          if (!placed.has(e.target)) {
            placed.add(e.target);
            mark(e.target);
          }
      };
      mark(node.id);
      return t;
    }
    for (const e of out.get(node.id) ?? []) {
      if (placed.has(e.target)) continue;
      t.children.push({ tree: build(byId.get(e.target)!, depth + 1, t), label: e.label, guard: e.kind === 'guard' });
    }
    return t;
  };
  const roots: TreeNode[] = [];
  for (const n of nodes) if (!hasIncoming.has(n.id) && !placed.has(n.id)) roots.push(build(n, 0));
  for (const n of nodes) if (!placed.has(n.id)) roots.push(build(n, 0));
  const all: TreeNode[] = [];
  const walk = (t: TreeNode) => {
    all.push(t);
    t.children.forEach((c) => walk(c.tree));
  };
  roots.forEach(walk);
  const selected = input.selectedId && all.some((t) => t.node.id === input.selectedId) ? input.selectedId : all[0].node.id;
  const badgesOf = (t: TreeNode) => {
    const list = nodeBadges(s, board, t.node);
    const effect = effectBadge(t.node);
    if (effect) list.push(effect);
    if (t.hidden) list.push({ text: `+${t.hidden}`, tone: 'branch' });
    return list;
  };
  const contentOf = (t: TreeNode) => {
    const b = badgesOf(t);
    return (journeyMarker(t.node) ? 2 : 0) + textWidth(label(t.node)) + (b.length ? 1 + badgesWidth(b) : 0);
  };
  const cardFor = (t: TreeNode, isSel: boolean, x: number, y: number, w: number, h: number): CardPaint => {
    const planned = t.node.planned || s.node_freshness?.[`${board.board_id}:${t.node.id}`]?.state === 'planned';
    return {
      x,
      y,
      w,
      h,
      style: isSel ? 'bold' : planned ? 'dashed' : 'round',
      border: isSel ? 'selected' : planned ? 'planned' : 'border',
      marker: journeyMarker(t.node),
      text: label(t.node),
      textTone: isSel ? 'title' : undefined,
      badges: badgesOf(t),
    };
  };
  const cards: CanvasCard[] = [];

  if (VW < 64) {
    // Narrow pane: a vertical stream of cards. Every child sits under a link line that says
    // how it is reached: `▼` for the main path, `┆▼` for guard bypasses, plus the edge label.
    let y = 0;
    const paints: CardPaint[] = [];
    const links: { x: number; y: number; guard: boolean; active: boolean; text?: string }[] = [];
    all.forEach((t, i) => {
      const indent = Math.min(t.depth, 4) * 2;
      if (t.parent) {
        const link = t.parent.children.find((c) => c.tree === t)!;
        links.push({
          x: indent + 1,
          y,
          guard: link.guard,
          active: t.node.id === selected || t.parent.node.id === selected,
          text: link.label,
        });
        y += 1;
      } else if (i) y += 1;
      const w = Math.max(12, Math.min(VW - indent, contentOf(t) + 4));
      const card: CanvasCard = { id: t.node.id, x: indent, y, width: w, height: 3, col: t.depth, row: i, neighbors: {} };
      t.card = card;
      cards.push(card);
      paints.push(cardFor(t, t.node.id === selected, indent, y, w, 3));
      y += 3;
    });
    const worldW = Math.max(VW, ...cards.map((c) => c.x + c.width));
    const buf = new CellBuffer(worldW, Math.max(1, y));
    for (const l of links) {
      const tone: Tone = l.active ? 'edgeActive' : 'edge';
      if (l.guard) buf.put(l.x, l.y, '┆', tone, 1);
      buf.put(l.x + (l.guard ? 1 : 0), l.y, '▼', tone, 1);
      const tx = l.x + (l.guard ? 3 : 2);
      if (l.text) buf.text(tx, l.y, fitText(l.text, VW - tx), l.active ? 'labelActive' : 'label', VW - tx);
    }
    for (const p of paints) paintCard(buf, p);
    for (const t of all) {
      const c = t.card!;
      const i = all.indexOf(t);
      if (i > 0) c.neighbors.up = all[i - 1].node.id;
      if (i + 1 < all.length) c.neighbors.down = all[i + 1].node.id;
      if (t.parent) c.neighbors.left = t.parent.node.id;
      if (t.children[0]) c.neighbors.right = t.children[0].tree.node.id;
    }
    const hits = cards.map((c) => ({ x: c.x, y: c.y, width: c.width, height: c.height, target: { kind: 'node' as const, id: c.id } }));
    return makeScene('journey', buf, cards, hits, selected);
  }

  // Wide: left-to-right tree. Each leaf takes one slot; a parent sits on its first child's row.
  let slot = 0;
  const assign = (t: TreeNode) => {
    if (!t.children.length) {
      t.slot = slot++;
      return;
    }
    t.children.forEach((c, i) => {
      assign(c.tree);
      if (!i) t.slot = c.tree.slot;
    });
  };
  roots.forEach(assign);
  const depths = Math.max(...all.map((t) => t.depth)) + 1;
  const colW = Array.from({ length: depths }, (_, d) =>
    clamp(Math.max(...all.filter((t) => t.depth === d).map(contentOf)) + 4, 12, 28),
  );
  const labelW = Array.from({ length: depths }, (_, d) =>
    Math.min(14, Math.max(0, ...all.filter((t) => t.depth === d + 1 && t.parent).map((t) => {
      const link = t.parent!.children.find((c) => c.tree === t);
      return link?.label ? textWidth(link.label) : 0;
    }))),
  );
  // Room for `─┬─` + label + `──▶`: trunk at +1, label after one rule cell, arrow before the card.
  const gaps = labelW.map((w) => (w ? 7 + w : 5));
  const total = () => colW.reduce((a, b) => a + b, 0) + gaps.slice(0, depths - 1).reduce((a, b) => a + b, 0);
  for (let d = 0; d < depths && total() > VW; d++) gaps[d] = Math.min(gaps[d], 5 + Math.min(labelW[d], 4));
  for (let d = 0; d < depths && total() > VW; d++) gaps[d] = 5;
  while (total() > VW && colW.some((w) => w > 12)) colW[colW.indexOf(Math.max(...colW))]--;
  const vgap = slot * 4 - 1 <= VH ? 1 : 0;
  const slotH = 3 + vgap;
  const colX: number[] = [];
  for (let d = 0; d < depths; d++) colX.push(d ? colX[d - 1] + colW[d - 1] + gaps[d - 1] : 0);
  all.forEach((t, i) => {
    const card: CanvasCard = {
      id: t.node.id,
      x: colX[t.depth],
      y: t.slot * slotH,
      width: colW[t.depth],
      height: 3,
      col: t.depth,
      row: i,
      neighbors: {},
    };
    t.card = card;
    cards.push(card);
  });

  const worldW = Math.max(VW, ...cards.map((c) => c.x + c.width));
  const worldH = Math.max(1, slot * slotH - vgap);
  const buf = new CellBuffer(worldW, worldH);
  // Trunks: `─┬─▶` on the parent's row, `├─▶` for middle children, `└─▶` last, guards `╰┄┄▶`.
  const labels: Route[] = [];
  for (const t of all) {
    if (!t.children.length) continue;
    const p = t.card!;
    const trunk = p.x + p.width + 1;
    const rowOf = (c: TreeNode) => c.card!.y + 1;
    const first = rowOf(t.children[0].tree),
      last = rowOf(t.children[t.children.length - 1].tree);
    const py = p.y + 1;
    const activeParent = t.node.id === selected;
    buf.line(p.x + p.width, py, '─', activeParent ? 'edgeActive' : 'edge');
    // Vertical trunk segments between child rows.
    t.children.forEach((c, i) => {
      if (!i) return;
      const from = rowOf(t.children[i - 1].tree),
        to = rowOf(c.tree);
      const tone: Tone = activeParent || c.tree.node.id === selected ? 'edgeActive' : 'edge';
      for (let y = from + 1; y < to; y++) buf.line(trunk, y, c.guard ? '┆' : '│', tone);
    });
    t.children.forEach((c, i) => {
      const y = rowOf(c.tree);
      const tone: Tone = activeParent || c.tree.node.id === selected ? 'edgeActive' : 'edge';
      let arms = 'r';
      if (y > first) arms += 'u';
      if (y < last) arms += 'd';
      if (y === py) arms += 'l';
      let glyph = glyphFor(arms);
      if (glyph === '╰' && !c.guard) glyph = '└';
      buf.line(trunk, y, glyph, tone);
      const tx = c.tree.card!.x;
      for (let x = trunk + 1; x < tx - 1; x++) buf.line(x, y, c.guard ? '┄' : '─', tone);
      buf.put(tx - 1, y, '▶', tone, 1);
      labels.push({ points: [[trunk, y], [tx - 1, y]], dashed: c.guard, active: tone === 'edgeActive', label: c.label });
      void i;
    });
    void last;
  }
  for (const r of labels) paintLabel(buf, r);
  for (const t of all) {
    const c = t.card!;
    paintCard(buf, cardFor(t, t.node.id === selected, c.x, c.y, c.width, c.height));
  }
  // Neighbors: → first child (main path before guards), ← parent, ↑/↓ siblings then the column.
  for (const t of all) {
    const c = t.card!;
    if (t.children.length) c.neighbors.right = (t.children.find((x) => !x.guard) ?? t.children[0]).tree.node.id;
    if (t.parent) c.neighbors.left = t.parent.node.id;
    const sibs = t.parent ? t.parent.children.map((x) => x.tree) : roots;
    const i = sibs.indexOf(t);
    if (i > 0) c.neighbors.up = sibs[i - 1].node.id;
    if (i >= 0 && i + 1 < sibs.length) c.neighbors.down = sibs[i + 1].node.id;
  }
  for (const c of cards) {
    const sameCol = cards.filter((o) => o.col === c.col);
    if (!c.neighbors.up) {
      const n = nearest(cards, c, 'up', sameCol);
      if (n) c.neighbors.up = n.id;
    }
    if (!c.neighbors.down) {
      const n = nearest(cards, c, 'down', sameCol);
      if (n) c.neighbors.down = n.id;
    }
  }
  fillSpatial(cards);
  const hits = cards.map((c) => ({ x: c.x, y: c.y, width: c.width, height: c.height, target: { kind: 'node' as const, id: c.id } }));
  return makeScene('journey', buf, cards, hits, selected);
}

// ---- Work white-box -----------------------------------------------------------------------------

const PHASE_NAMES: Record<string, string> = {
  explore: '调研',
  implement: '改造',
  verify: '验证',
  review: '审阅',
  execute: '执行',
  other: '其他',
};
const STATUS: Record<string, Badge> = {
  ok: { text: '✓', tone: 'ok' },
  running: { text: '●', tone: 'labelActive' },
  error: { text: '!', tone: 'error' },
  cancelled: { text: '×', tone: 'muted' },
  retry: { text: '↻', tone: 'branch' },
  skipped: { text: '–', tone: 'muted' },
};
const statusOf = (st: string): Badge => STATUS[st] ?? { text: '·', tone: 'muted' };
const circled = (i: number) => (i < 20 ? String.fromCodePoint(0x2460 + i) : `${i + 1}.`);

/** Card ids in the work scene: `run:<id>`, `phase:<i>`, `module:<i>` and `expand_spans`. */
export const workCardId = {
  run: (id: string) => `run:${id}`,
  phase: (i: number) => `phase:${i}`,
  module: (i: number) => `module:${i}`,
  expand: 'expand_spans',
} as const;

export function buildWorkScene(input: WorkSceneInput): CanvasScene {
  const VW = Math.max(1, input.viewportWidth);
  const VH = Math.max(1, input.viewportHeight);
  const runs: Run[] = input.runs;
  if (!runs.length)
    return messageScene('work', VW, VH, '尚无运行记录', '在项目中启动 Claude Code 或 Codex，工作阶段会在这里更新');
  const run = runs.find((r) => r.id === input.selectedRunId) ?? runs[0];
  const phases = run.phases ?? [];
  const modules = run.touched_modules ?? [];
  const cards: CanvasCard[] = [];
  const hits: WorldHit[] = [];
  type Draw = (buf: CellBuffer) => void;
  const draws: Draw[] = [];
  const add = (id: string, x: number, y: number, width: number, height: number, target: HitTarget, col: number, row: number) => {
    cards.push({ id, x, y, width, height, col, row, neighbors: {} });
    hits.push({ x, y, width, height, target });
  };
  const wrapW = Math.max(24, VW);
  let maxX = 0;

  // Run selector pills, wrapped to the viewport width.
  let x = 0,
    y = 0;
  runs.forEach((r, i) => {
    const st = statusOf(r.status);
    const text = fitText(`${r.harness} · ${r.title}`, 30);
    const w = textWidth(text) + 4 + 2;
    if (x && x + w > wrapW) {
      x = 0;
      y++;
    }
    const px = x,
      py = y,
      active = r.id === run.id;
    draws.push((buf) => {
      buf.text(px, py, '[', active ? 'pillActive' : 'muted');
      buf.text(px + 1, py, ` ${st.text} `, active ? 'pillActive' : st.tone);
      buf.text(px + 4, py, text, active ? 'pillActive' : 'pill');
      buf.text(px + 4 + textWidth(text), py, ' ]', active ? 'pillActive' : 'muted');
    });
    add(workCardId.run(r.id), px, py, w, 1, { kind: 'run', id: r.id }, i, 0);
    x += w + 1;
    maxX = Math.max(maxX, x);
  });

  // Horizontal phase track: boxed phases joined by `──▶`.
  y += 2;
  const trackY = y;
  const selPhase = clamp(input.selectedPhaseIndex, 0, Math.max(0, phases.length - 1));
  if (!phases.length) {
    draws.push((buf) => buf.text(0, trackY + 1, '等待首个工作阶段', 'muted'));
  }
  x = 0;
  phases.forEach((p, i) => {
    const st = statusOf(p.status);
    const title = `${circled(i)} ${PHASE_NAMES[p.kind] ?? p.title} ${st.text}`;
    // Border corner + `─ ` + title + ` ─` + corner.
    const tw = textWidth(title) + 6;
    const w = clamp(textWidth(p.summary || '') + 4, tw, Math.max(tw, 26));
    const px = x,
      active = i === selPhase;
    draws.push((buf) => {
      drawBox(buf, px, trackY, w, 3, active ? 'bold' : 'round', active ? 'selected' : 'border');
      // Title sits in the top border: `╭─ ① 调研 ✓ ─╮`.
      const name = `${circled(i)} ${PHASE_NAMES[p.kind] ?? p.title}`;
      buf.put(px + 2, trackY, ' ', undefined, 1);
      const used = buf.text(px + 3, trackY, name, active ? 'title' : undefined);
      buf.put(px + 3 + used, trackY, ' ', undefined, 1);
      buf.text(px + 4 + used, trackY, st.text, st.tone);
      buf.put(px + 4 + used + textWidth(st.text), trackY, ' ', undefined, 1);
      const summary = p.summary || p.title;
      if (summary) buf.text(px + 2, trackY + 1, fitText(summary, w - 4), 'muted', w - 4);
      if (i + 1 < phases.length) {
        buf.line(px + w, trackY + 1, '─', 'edge');
        buf.line(px + w + 1, trackY + 1, '─', 'edge');
        buf.put(px + w + 2, trackY + 1, '▶', 'edge', 1);
      }
    });
    add(workCardId.phase(i), px, trackY, w, 3, { kind: 'phase', index: i }, i, 1);
    x += w + 3;
    maxX = Math.max(maxX, x - 3);
  });

  // Conclusion headline.
  y = trackY + 4;
  const headline = run.macro_summary || run.title;
  const headY = y;
  draws.push((buf) => buf.text(0, headY, fitText(headline, wrapW), 'title', wrapW));

  // Touched modules (jump to the map card) and the raw step toggle, wrapped.
  y += 1;
  const lead = modules.length ? `涉及模块 ${modules.length}` : '未关联地图模块';
  const leadY = y;
  draws.push((buf) => buf.text(0, leadY, lead, 'muted'));
  x = textWidth(lead) + 2;
  const pillCards: { id: string; text: string; x: number; y: number; w: number; target: HitTarget; tone: Tone }[] = [];
  modules.forEach((m, i) => {
    const text = `${fitText(m.title, 20)} · ${m.span_count} 步`;
    const w = textWidth(text) + 4;
    if (x + w > wrapW) {
      x = 2;
      y++;
    }
    pillCards.push({
      id: workCardId.module(i),
      text,
      x,
      y,
      w,
      target: { kind: 'module', board_id: m.board_id, node_id: m.node_id, index: i },
      tone: 'pill',
    });
    x += w + 1;
  });
  const spans = run.spans ?? [];
  const toggle = input.spansExpanded ? `▾ 收起 ${spans.length} 条明细` : `▸ 查看 ${spans.length} 条明细`;
  const tw = textWidth(toggle) + 4;
  if (x + tw > wrapW) {
    x = 2;
    y++;
  }
  pillCards.push({ id: workCardId.expand, text: toggle, x, y, w: tw, target: { kind: 'expand_spans' }, tone: 'drill' });
  const focused = input.focusedId && (input.focusedId === workCardId.expand || /^(run|phase|module):/.test(input.focusedId))
    ? input.focusedId
    : phases.length
      ? workCardId.phase(selPhase)
      : workCardId.run(run.id);
  pillCards.forEach((p, i) => {
    draws.push((buf) => {
      const active = p.id === focused;
      buf.text(p.x, p.y, '[', active ? 'pillActive' : 'muted');
      buf.text(p.x + 1, p.y, ` ${p.text} `, active ? 'pillActive' : p.tone);
      buf.text(p.x + p.w - 1, p.y, ']', active ? 'pillActive' : 'muted');
    });
    add(p.id, p.x, p.y, p.w, 1, p.target, i, 2 + p.y - leadY);
    maxX = Math.max(maxX, p.x + p.w);
  });
  y += 1;

  // Raw steps, only when expanded.
  if (input.spansExpanded) {
    for (const sp of spans) {
      const st = statusOf(sp.status);
      const sy = y++;
      draws.push((buf) => {
        buf.text(2, sy, st.text, st.tone);
        const rest = `${sp.tool_name} · ${sp.title}`;
        buf.text(4, sy, fitText(rest, wrapW - 4), undefined, wrapW - 4);
      });
    }
  }

  const buf = new CellBuffer(Math.max(VW, maxX), Math.max(1, y));
  for (const d of draws) d(buf);
  // Bands top to bottom: runs, phases, modules + toggle. ←/→ walk a band in reading order
  // (wrapping lines included); ↑/↓ jump to the nearest card of the next band that has any.
  const band = (c: CanvasCard) => (c.id.startsWith('run:') ? 0 : c.id.startsWith('phase:') ? 1 : 2);
  const bands = [0, 1, 2].map((b) => cards.filter((c) => band(c) === b).sort((a, z) => a.y - z.y || a.x - z.x));
  const closest = (from: CanvasCard, pool: CanvasCard[]) =>
    pool.reduce<CanvasCard | undefined>(
      (best, c) =>
        !best || Math.abs(centerX(c) - centerX(from)) + Math.abs(c.y - from.y) * 2 <
          Math.abs(centerX(best) - centerX(from)) + Math.abs(best.y - from.y) * 2
          ? c
          : best,
      undefined,
    );
  for (const c of cards) {
    const b = band(c);
    const list = bands[b];
    const i = list.indexOf(c);
    if (i > 0) c.neighbors.left = list[i - 1].id;
    if (i + 1 < list.length) c.neighbors.right = list[i + 1].id;
    // Within a wrapped band, ↑/↓ first move between its own lines.
    const above = list.filter((o) => o.y < c.y);
    const below = list.filter((o) => o.y > c.y);
    const upPool = above.length ? above.filter((o) => o.y === Math.max(...above.map((a) => a.y))) : bands.slice(0, b).reverse().find((x) => x.length);
    const downPool = below.length ? below.filter((o) => o.y === Math.min(...below.map((a) => a.y))) : bands.slice(b + 1).find((x) => x.length);
    const up = upPool && closest(c, upPool);
    const down = downPool && closest(c, downPool);
    if (up) c.neighbors.up = up.id;
    if (down) c.neighbors.down = down.id;
  }
  const focusedId = cards.some((c) => c.id === focused) ? focused : cards[0]?.id;
  return makeScene('work', buf, cards, hits, focusedId);
}

// ---- Camera & navigation ------------------------------------------------------------------------

/**
 * Smallest pan that keeps the focused card inside the viewport with a small margin, so
 * moving between neighbours scrolls one step at a time instead of jumping.
 */
export function focusScroll(
  scene: CanvasScene,
  width: number,
  height: number,
  prevX: number,
  prevY: number,
): { scrollX: number; scrollY: number } {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const maxX = Math.max(0, scene.worldWidth - w);
  const maxY = Math.max(0, scene.worldHeight - h);
  let scrollX = clamp(Math.floor(prevX) || 0, 0, maxX);
  let scrollY = clamp(Math.floor(prevY) || 0, 0, maxY);
  const card = scene.cards.find((c) => c.id === scene.focusedId);
  if (!card || !w || !h) return { scrollX, scrollY };
  const marginX = Math.min(4, Math.floor(w / 6));
  const marginY = Math.min(1, Math.floor(h / 6));
  if (card.width + 2 * marginX >= w) scrollX = card.x - marginX;
  else if (card.x - marginX < scrollX) scrollX = card.x - marginX;
  else if (card.x + card.width + marginX > scrollX + w) scrollX = card.x + card.width + marginX - w;
  if (card.height + 2 * marginY >= h) scrollY = card.y - marginY;
  else if (card.y - marginY < scrollY) scrollY = card.y - marginY;
  else if (card.y + card.height + marginY > scrollY + h) scrollY = card.y + card.height + marginY - h;
  return { scrollX: clamp(scrollX, 0, maxX), scrollY: clamp(scrollY, 0, maxY) };
}

export function neighborOf(scene: CanvasScene, id: string | undefined, dir: NavDir): string | undefined {
  const from = scene.cards.find((c) => c.id === id) ?? scene.cards.find((c) => c.id === scene.focusedId);
  if (!from) return scene.cards[0]?.id;
  if (from.id !== id) return from.id;
  return from.neighbors[dir];
}
