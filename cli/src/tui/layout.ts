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
import { CellBuffer, cleanText, drawBox, fitText, glyphFor, textWidth, type BoxStyle, type Tone } from './canvas.js';
import { drift, type Board, type Run, type Snapshot, type Step, type View } from './model.js';
import type { ChangeCounts } from './git.js';

/**
 * 2D spatial layouts for the terminal canvas (docs/CONTRACT.md §8.4).
 *
 * Each builder lays cards out on a virtual world, routes orthogonal connectors between
 * them, paints everything once into a CellBuffer and returns a scene whose `render()`
 * only clips that picture to the viewport. The primary target is tmux Layout A, a wide
 * bottom strip of about 120–180 × 16–22 cells; narrower panes scroll or stack.
 */

type Point = [number, number];
/** `keep`: never dropped for room (drift); the title and other badges shrink first. */
type Badge = { text: string; tone: Tone; keep?: boolean };
/** Narrowest card that still fits a drift badge next to a few title cells. */
const DRIFT_MIN_W = 14;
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

function nodeBadges(s: Snapshot, board: Board, n: Step, changes?: ChangeCounts): Badge[] {
  const key = `${board.board_id}:${n.id}`;
  const out: Badge[] = [];
  // Drift comes first: it is the one badge that says this card no longer matches the code.
  const d = drift(s, board, n);
  if (d === 'missing') out.push({ text: '!缺失', tone: 'error', keep: true });
  else if (d === 'stale') out.push({ text: '△变动', tone: 'branch', keep: true });
  // Uncommitted files of this module: ✎ in the working tree, ● staged for the next commit.
  const git = changes?.get(key);
  if (git?.unstaged) out.push({ text: `✎${git.unstaged}`, tone: 'branch' });
  if (git?.staged) out.push({ text: `●${git.staged}`, tone: 'ok' });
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
  const badges = [...c.badges];
  const titleW = textWidth(c.text);
  const remaining = () => room - badgesWidth(badges) - 1;
  // Prefer a slightly shorter title over losing the entire subtitle to a compact badge.
  const below = c.h >= 4 && badges.length > 0 && remaining() < titleW && (!c.sub || remaining() < 8);
  // Drop the last badge that may go; drift badges stay and the title gives way instead.
  const drop = () => {
    for (let i = badges.length - 1; i >= 0; i--) if (!badges[i].keep) return !!badges.splice(i, 1);
    return false;
  };
  while (badges.length && (below ? badgesWidth(badges) > inner : remaining() < Math.min(4, titleW)) && drop());
  // Only a card too narrow for the drift badge itself loses it (never happens at DRIFT_MIN_W).
  while (badges.length && badgesWidth(badges) > (below ? inner : room)) badges.pop();
  const bw = badgesWidth(badges);
  const titleRoom = below || !badges.length ? room : room - bw - 1;
  if (titleRoom > 0) buf.text(x, c.y + 1, fitText(c.text, titleRoom), c.textTone, titleRoom);
  if (badges.length) {
    const badgeRow = c.y + (below ? 2 : 1);
    let bx = c.x + c.w - 2 - bw;
    for (const b of badges) {
      bx += buf.text(bx, badgeRow, b.text, b.tone, c.x + c.w - 2 - bx) + 1;
    }
  }
  const subRoom = below && bw ? inner - bw - 1 : inner;
  if (c.h >= 4 && c.sub && subRoom >= 4) buf.text(c.x + 2, c.y + 2, fitText(c.sub, subRoom), 'muted', subRoom);
}

// ---- Connector routing --------------------------------------------------------------------------

interface Route {
  points: Point[];
  dashed: boolean;
  active: boolean;
  label?: string;
  /** Arrow direction for the last cell (needed when the last move is not toward the card). */
  head?: 'r' | 'l' | 'u' | 'd';
  /** Which side of the first cell faces the source card (default: behind the first move). */
  tail?: 'r' | 'l' | 'u' | 'd';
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
    arms += i ? dirOf(cells[i], cells[i - 1]) : (route.tail ?? opposite[arms]);
    buf.line(cells[i][0], cells[i][1], glyphFor(arms, route.dashed), tone);
  }
  const last = cells[cells.length - 1];
  buf.put(last[0], last[1], ARROW[route.head ?? dirOf(cells[cells.length - 2], last)], tone, 1);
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
  const text = labelText(route.label, best.len - 2);
  if (!text) return;
  const w = textWidth(text);
  const start = best.x + Math.floor((best.len - w) / 2);
  for (let i = -1; i <= w; i++) {
    const ch = buf.get(start + i, best.y);
    if (ch !== '─' && ch !== '┄') return;
  }
  buf.text(start, best.y, text, route.active ? 'labelActive' : 'label');
}

/**
 * Label as it will be shown in `room` cells: cleaned first (SGR, tabs, controls removed),
 * and only marked `…` when the cleaned text really does not fit. A cut label keeps at
 * least three cells of real text and never ends on half a surrogate pair or a space.
 */
export function labelText(raw: string | undefined, room: number) {
  const full = cleanText(raw ?? '').trim();
  if (!full || room < 2) return '';
  if (textWidth(full) <= room) return full;
  const cut = fitText(full, room);
  const kept = cut.slice(0, -1).trimEnd();
  if (textWidth(kept) < 3) return '';
  return kept + '…';
}

/** Horizontal cells each route covers, used to keep labels off shared trunk segments. */
function horizontalCells(route: Route) {
  const set = new Set<string>();
  const cells = rasterize(route.points);
  for (let i = 1; i < cells.length; i++)
    if (cells[i][1] === cells[i - 1][1]) {
      set.add(`${cells[i - 1][0]},${cells[i - 1][1]}`);
      set.add(`${cells[i][0]},${cells[i][1]}`);
    }
  return set;
}

/**
 * Picks each label's segment from the cells only that route uses. When the only room left
 * is shared, the highlighted route gets it, so a dim edge's verb never sits on the bright path.
 */
function paintLabels(buf: CellBuffer, routes: Route[], cards: CanvasCard[]) {
  const owners = new Map<string, Route[]>();
  for (const r of routes) for (const k of horizontalCells(r)) owners.set(k, [...(owners.get(k) ?? []), r]);
  // Highlighted labels claim space first.
  const ordered = [...routes.filter((r) => r.active), ...routes.filter((r) => !r.active)];
  const taken = new Set<string>();
  // Card fills come later. Reserve their full footprints and a one-cell margin on each side.
  for (const c of cards)
    for (let y = c.y; y < c.y + c.height; y++)
      for (let x = c.x - 1; x <= c.x + c.width; x++) taken.add(`${x},${y}`);
  for (const r of ordered) {
    if (!r.label?.trim()) continue;
    const mine = (x: number, y: number) => {
      const k = `${x},${y}`;
      const who = owners.get(k) ?? [];
      const ch = buf.get(x, y);
      return (ch === '─' || ch === '┄') && !taken.has(k) &&
        (who.length === 1 || (r.active && who.every((o) => o === r || !o.active)));
    };
    let best: { x: number; y: number; len: number } | undefined;
    for (let i = 1; i < r.points.length; i++) {
      const [ax, ay] = r.points[i - 1];
      const [bx, by] = r.points[i];
      if (ay !== by) continue;
      // Longest run of cells this route owns, one plain cell kept at each end.
      let runStart = -1;
      for (let x = Math.min(ax, bx) + 1; x <= Math.max(ax, bx); x++) {
        const ok = x < Math.max(ax, bx) && mine(x, ay);
        if (ok && runStart < 0) runStart = x;
        if (!ok && runStart >= 0) {
          const len = x - runStart - 2;
          if (!best || len > best.len) best = { x: runStart + 1, y: ay, len };
          runStart = -1;
        }
      }
    }
    const text = best && best.len >= 2 ? labelText(r.label, best.len) : '';
    if (best && text) {
      const w = textWidth(text);
      const start = best.x + Math.floor((best.len - w) / 2);
      buf.text(start, best.y, text, r.active ? 'labelActive' : 'label');
      for (let i = -1; i <= w; i++) taken.add(`${start + i},${best.y}`);
      continue;
    }
    // No horizontal room (e.g. a bypass that runs down the side of a column): write the
    // label beside the middle of its longest vertical leg, on empty cells only.
    sideLabel(buf, r, taken);
  }
}

function sideLabel(buf: CellBuffer, r: Route, taken: Set<string>) {
  let leg: { x: number; y0: number; y1: number } | undefined;
  for (let i = 1; i < r.points.length; i++) {
    const [ax, ay] = r.points[i - 1];
    const [bx, by] = r.points[i];
    if (ax !== bx) continue;
    const y0 = Math.min(ay, by) + 1,
      y1 = Math.max(ay, by) - 1;
    if (y1 >= y0 && (!leg || y1 - y0 > leg.y1 - leg.y0)) leg = { x: ax, y0, y1 };
  }
  if (!leg) return;
  const y = Math.floor((leg.y0 + leg.y1) / 2);
  const x = leg.x + 2;
  let room = 0;
  while (room < 14 && buf.isEmpty(x + room, y) && !taken.has(`${x + room},${y}`)) room++;
  // Keep one empty cell after the label so it never touches the next column's lines.
  if (room < 4) return;
  const text = labelText(r.label, room - 1);
  if (text) {
    const used = buf.text(x, y, text, r.active ? 'labelActive' : 'label');
    taken.add(`${x + used},${y}`);
  }
}

function paintRoutes(buf: CellBuffer, routes: Route[], cards: CanvasCard[]) {
  // Dim edges first so highlighted ones win at shared trunks and junctions.
  const ordered = [...routes.filter((r) => !r.active), ...routes.filter((r) => r.active)];
  for (const r of ordered) paintRoute(buf, r);
  paintLabels(buf, ordered, cards);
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

/** Card in `pool` whose vertical center is closest to `from`'s. */
function closestY(from: CanvasCard, pool: CanvasCard[]) {
  let best: CanvasCard | undefined;
  for (const c of pool)
    if (!best || Math.abs(centerY(c) - centerY(from)) < Math.abs(centerY(best) - centerY(from))) best = c;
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

/**
 * Longest-path rank from the sources. Cycles are cut deterministically: a depth-first walk
 * in input order marks every edge into a node still on the walk's stack as a back edge, and
 * ranks follow only the remaining (acyclic) edges. So in A ⇄ B, listed A first, A ranks
 * before B and B → A is the return edge.
 */
function ranks(nodes: Step[], edges: Board['edges']) {
  const outgoing = new Map<string, Board['edges']>();
  for (const e of edges) outgoing.set(e.source, [...(outgoing.get(e.source) ?? []), e]);
  const state = new Map<string, 1 | 2>();
  const back = new Set<Board['edges'][number]>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of outgoing.get(id) ?? []) {
      const s = state.get(e.target);
      if (s === 1) back.add(e);
      else if (!s) visit(e.target);
    }
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  const incoming = new Map<string, string[]>();
  for (const e of edges) if (!back.has(e)) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const memo = new Map<string, number>();
  const rank = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    let r = 0;
    for (const src of incoming.get(id) ?? []) r = Math.max(r, rank(src) + 1);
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

  // Only adjacent edges compete for fan-out branches. A shared target takes precedence:
  // keep its trunk near the target, leaving the long labelled legs on the source side.
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const e of edges) {
    if (colOf.get(e.target)! !== colOf.get(e.source)! + 1) continue;
    incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
    outgoing.set(e.source, (outgoing.get(e.source) ?? 0) + 1);
  }
  const fanOut = (e: Board['edges'][number]) =>
    colOf.get(e.target)! === colOf.get(e.source)! + 1 && (outgoing.get(e.source) ?? 0) > 1 && incoming.get(e.target) === 1;
  const fanOutSources = new Set<string>();
  const channelTargets = new Set<string>();
  for (const e of edges) {
    if (fanOut(e)) fanOutSources.add(e.source);
    else if (colOf.get(e.source)! < colOf.get(e.target)!) channelTargets.add(e.target);
  }
  const lanes = columns.slice(0, -1).map((col, ci) => {
    // Put the smaller fans inside: an outer fan can turn into a target on an inner
    // source's row without running along that source's outgoing line.
    const sources = col.nodes
      .filter((n) => fanOutSources.has(n.id))
      .sort((a, b) => outgoing.get(a.id)! - outgoing.get(b.id)!);
    const targets = columns[ci + 1].nodes.filter((n) => channelTargets.has(n.id));
    return { sources, targets };
  });

  // Sizes: generous gaps (room for edge labels) on the wide strip, tighter when narrow.
  const content = (n: Step) => {
    const b = nodeBadges(s, board, n, input.changes);
    return textWidth(label(n)) + (b.length ? 1 + badgesWidth(b) : 0);
  };
  const minW = columns.map((c) => (c.nodes.some((n) => drift(s, board, n)) ? DRIFT_MIN_W : 12));
  const widths = columns.map((c, ci) =>
    clamp(Math.max(...c.nodes.map(content), textWidth(c.title ?? '')) + 4, minW[ci], 26),
  );
  let gap = 14;
  // [source end + 2, target x - 4] has gap - 5 slots. Only widen the affected
  // gutter if even single-cell spacing would force two sources onto the same trunk.
  const gapAt = (ci: number) => Math.max(gap, lanes[ci].sources.length + 5);
  const total = () => widths.reduce((a, b) => a + b, 0) + lanes.reduce((sum, _, ci) => sum + gapAt(ci), 0);
  for (const g of [12, 10, 8, 7]) if (total() > VW) gap = g;
  // Shrink the widest column first, never a drifted column below DRIFT_MIN_W: scroll instead.
  for (;;) {
    if (total() <= VW) break;
    const free = widths.map((w, ci) => (w > minW[ci] ? w : -1));
    const widest = Math.max(...free);
    if (widest < 0) break;
    widths[free.indexOf(widest)]--;
  }
  if (columns.length > 1 && total() < VW) {
    // Leave room for rightmost bypass/return channels (sideX plus an optional loop offset).
    const exits = edges.filter((e) => colOf.get(e.source) === columns.length - 1).length;
    const spare = Math.max(0, VW - total() - (exits ? exits + 2 : 0));
    const extraGap = Math.min(22 - gap, Math.floor(spare / (columns.length - 1)));
    gap += extraGap;
    for (let left = spare - extraGap * (columns.length - 1); left > 0; left--) {
      const narrowest = Math.min(...widths);
      if (narrowest >= 28) break;
      widths[widths.indexOf(narrowest)]++;
    }
  }
  const tallest = Math.max(...columns.map((c) => c.nodes.length));
  const top = columns.some((c) => c.title) ? 1 : 0;
  const cardH = top + tallest * 4 + (tallest - 1) <= VH ? 4 : 3;
  const vgap = 1;
  const colX = [0];
  const fanOutIndex = new Map<string, number>();
  const channelIndex = new Map<string, number>();
  lanes.forEach(({ sources, targets }, ci) => {
    const space = gapAt(ci);
    colX.push(colX[ci] + widths[ci] + space);
    // Allocate from opposite ends, reserving at least the target-side channel at T.x - 3.
    const slots = space - 4;
    const step = 2 * sources.length - 1 + Math.max(1, targets.length) <= slots ? 2 : 1;
    sources.forEach((n, i) => fanOutIndex.set(n.id, i * step));
    const used = sources.length ? (sources.length - 1) * step + 1 : 0;
    targets.forEach((n, i) => channelIndex.set(n.id, Math.min(i, slots - used - 1)));
  });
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

  const cardRows = (ci: number) =>
    cards.filter((c) => c.col === ci).map((c) => [c.y, c.y + c.height - 1] as const);
  const bottom = Math.max(...cards.map((c) => c.y + c.height));
  const free = (y: number, from: number, to: number) => {
    for (let ci = from; ci <= to; ci++) if (cardRows(ci).some(([a, b]) => y >= a && y <= b)) return false;
    return true;
  };
  // Return lanes run below every card (first lane one row under the lowest bottom border),
  // so a back edge never passes through a card and is never erased when cards are painted.
  let backLane = 0,
    loop = 0;
  // Vertical channels just right of each column, shared by back edges and same-column bypasses.
  const sideUsed = new Map<number, number>();
  const sideX = (ci: number) => {
    const k = sideUsed.get(ci) ?? 0;
    sideUsed.set(ci, k + 1);
    return colX[ci] + widths[ci] + 1 + Math.min(k, Math.max(0, gap - 4));
  };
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
      const chan = fanOut(e) ? S.x + S.width + 2 + fanOutIndex.get(S.id)! : T.x - 3 - channelIndex.get(T.id)!;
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
      const adjacent = !between && Math.abs(T.y - S.y) === S.height + vgap;
      // A plain call between neighbours is one arrow in the gap; anything that needs a dashed
      // line or a label goes round the side so the meaning stays visible.
      if (adjacent && !route.dashed && !route.label?.trim()) {
        route.points = [[cx, T.y > S.y ? T.y - 1 : S.y - 1]];
        route.head = T.y > S.y ? 'd' : 'u';
      } else {
        const rx = sideX(S.col) + (loop++ % 2);
        route.points = [[S.x + S.width, sy], [rx, sy], [rx, ty], [T.x + T.width, ty]];
      }
    } else {
      // Backward edge, on a lane one row below the lowest bottom port. Each end uses its
      // card's bottom port when nothing sits under it in the column; otherwise it goes out
      // (or in) through the free channel right of the column, so no card is crossed.
      // Both ends use the cards' bottom ports, so they never meet a forward edge on a side.
      // With a card below, the leg runs along the one-row gap under the card to the free
      // channel right of the column, then down to the lane.
      const lane = bottom + 1 + backLane++;
      const hasBelow = (c: CanvasCard) => cards.some((o) => o.col === c.col && o.y > c.y);
      const sx = S.x + Math.floor(S.width / 2) + 1,
        tx = T.x + Math.floor(T.width / 2) - 1;
      const gs = S.y + S.height,
        gt = T.y + T.height;
      const out: Point[] = hasBelow(S)
        ? (() => {
            const rx = sideX(S.col);
            return [[sx, gs], [rx, gs], [rx, lane]];
          })()
        : [[sx, gs], [sx, lane]];
      // Entering a card that has another card below it: come up the side channel and turn
      // into the card's right edge with `◀`, since its bottom port faces that other card.
      const into: Point[] = hasBelow(T)
        ? (() => {
            const rx = sideX(T.col);
            return [[rx, lane], [rx, ty], [T.x + T.width, ty]];
          })()
        : [[tx, lane], [tx, gt]];
      route.points = [...out, ...into];
      route.tail = 'u';
      route.head = hasBelow(T) ? 'l' : 'u';
    }
    return route;
  });

  const ext = extent(routes);
  const worldW = Math.max(VW, ...cards.map((c) => c.x + c.width), ext.w);
  const worldH = Math.max(...cards.map((c) => c.y + c.height), ext.h);
  const buf = new CellBuffer(worldW, worldH);
  paintRoutes(buf, routes, cards);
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
      border: isSel ? 'selected' : planned ? 'planned' : drift(s, board, n) === 'missing' ? 'error' : 'border',
      text: label(n),
      textTone: isSel ? 'title' : undefined,
      badges: nodeBadges(s, board, n, input.changes),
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
    // ←/→ always step into the adjacent column, so no column can be skipped over by a long
    // edge. Inside that column, a connected card wins, otherwise the nearest one.
    const step = (dir: 1 | -1, linked: string[]) => {
      const next = byCol[card.col + dir];
      if (!next?.length) return undefined;
      const peers = next.filter((c) => linked.includes(c.id));
      return nearest(cards, card, dir > 0 ? 'right' : 'left', peers.length ? peers : next) ?? closestY(card, peers.length ? peers : next);
    };
    const right = step(1, edges.filter((e) => e.source === card.id).map((e) => e.target));
    const left = step(-1, edges.filter((e) => e.target === card.id).map((e) => e.source));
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

/**
 * Routes for merge edges (a second way into a step that already has a tree parent). Each
 * runs from the source's right edge through the gap left of the target's column and enters
 * with `▶`. A merge whose path would cross another card is not drawn; its count lands in
 * `blocked` so the target card can show `汇入N` instead.
 */
function planMerges(merges: Board['edges'], all: TreeNode[], selected: string, blocked: Map<string, number>) {
  const cards = all.map((t) => t.card!);
  const byId = new Map(all.map((t) => [t.node.id, t.card!]));
  const overlaps = (x0: number, x1: number, y0: number, y1: number, skip: CanvasCard[]) =>
    cards.some(
      (c) =>
        !skip.includes(c) &&
        x0 <= c.x + c.width - 1 &&
        x1 >= c.x &&
        y0 <= c.y + c.height - 1 &&
        y1 >= c.y,
    );
  const routes: Route[] = [];
  merges.forEach((e, k) => {
    const S = byId.get(e.source),
      T = byId.get(e.target);
    if (!S || !T) return;
    const sy = S.y + 1,
      ty = T.y + 1;
    const chan = T.x - 2 - (k % 2);
    const clear =
      T.x > S.x + S.width + 3 &&
      !overlaps(S.x + S.width, chan, sy, sy, [S, T]) &&
      !overlaps(chan, chan, Math.min(sy, ty), Math.max(sy, ty), [S, T]);
    if (!clear) {
      blocked.set(e.target, (blocked.get(e.target) ?? 0) + 1);
      return;
    }
    routes.push({
      points: [[S.x + S.width, sy], [chan, sy], [chan, ty], [T.x - 1, ty]],
      dashed: e.kind === 'guard',
      active: e.source === selected || e.target === selected,
      label: e.label,
    });
  });
  return routes;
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

  // Outgoing edges: normal ones first, guard bypasses after them.
  const out = new Map<string, Board['edges']>();
  for (const e of edges) out.set(e.source, [...(out.get(e.source) ?? []), e]);
  for (const [k, list] of out)
    out.set(k, [...list.filter((e) => e.kind !== 'guard'), ...list.filter((e) => e.kind === 'guard')]);
  const hasIncoming = new Set(edges.map((e) => e.target));

  // 1. Starting points: real roots, then one node per cycle-only component.
  const starts: Step[] = nodes.filter((n) => !hasIncoming.has(n.id));
  {
    const seen = new Set<string>();
    const reach = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      for (const e of out.get(id) ?? []) reach(e.target);
    };
    starts.forEach((n) => reach(n.id));
    for (const n of nodes)
      if (!seen.has(n.id)) {
        starts.push(n);
        reach(n.id);
      }
  }
  // 2. Visible set: everything reachable from a start through nodes that are not collapsed.
  //    A step stays visible as long as any open path leads to it (merge edges included).
  const visible = new Set<string>();
  const openWalk = (id: string) => {
    if (visible.has(id)) return;
    visible.add(id);
    if (collapsed(byId.get(id)!)) return;
    for (const e of out.get(id) ?? []) openWalk(e.target);
  };
  starts.forEach((n) => openWalk(n.id));
  // 3. Spanning tree over the visible set: each node keeps its first parent (in BFS order,
  //    normal edges before guards); other visible-to-visible edges are drawn as merges.
  const placed = new Set<string>();
  const merges: Board['edges'] = [];
  const roots: TreeNode[] = [];
  const queue: TreeNode[] = [];
  for (const n of starts) {
    if (!visible.has(n.id) || placed.has(n.id)) continue;
    placed.add(n.id);
    const t: TreeNode = { node: n, depth: 0, children: [], hidden: 0, slot: 0 };
    roots.push(t);
    queue.push(t);
  }
  const branches = new Map<string, number>();
  while (queue.length) {
    const t = queue.shift()!;
    const list = out.get(t.node.id) ?? [];
    branches.set(t.node.id, list.length);
    if (collapsed(t.node)) continue;
    for (const e of list) {
      if (!visible.has(e.target)) continue;
      if (placed.has(e.target)) {
        merges.push(e);
        continue;
      }
      placed.add(e.target);
      const child: TreeNode = { node: byId.get(e.target)!, depth: t.depth + 1, children: [], hidden: 0, parent: t, slot: 0 };
      t.children.push({ tree: child, label: e.label, guard: e.kind === 'guard' });
      queue.push(child);
    }
  }
  // 4. Hidden count: descendants of a collapsed step that no open path reaches. A step
  //    hidden behind several collapsed steps is counted once, under the first in tree order.
  const counted = new Set<string>();
  const hiddenBelow = (id: string) => {
    let n = 0;
    const go = (from: string) => {
      for (const e of out.get(from) ?? [])
        if (!visible.has(e.target) && !counted.has(e.target)) {
          counted.add(e.target);
          n++;
          go(e.target);
        }
    };
    go(id);
    return n;
  };
  const walkAll = (t: TreeNode, f: (t: TreeNode) => void) => {
    f(t);
    t.children.forEach((c) => walkAll(c.tree, f));
  };
  roots.forEach((r) => walkAll(r, (t) => (t.hidden = collapsed(t.node) ? hiddenBelow(t.node.id) : 0)));
  // Merges the wide layout cannot draw without crossing a card; their target says `汇入N`.
  const blockedMerges = new Map<string, number>();
  const all: TreeNode[] = [];
  const walk = (t: TreeNode) => {
    all.push(t);
    t.children.forEach((c) => walk(c.tree));
  };
  roots.forEach(walk);
  const selected = input.selectedId && all.some((t) => t.node.id === input.selectedId) ? input.selectedId : all[0].node.id;
  // Branch steps show how many ways they go (`◇2`); collapsed steps show what is folded away
  // (`▸3`). Neither looks like the blue drill-down count (`+N`) from a child board.
  const badgesOf = (t: TreeNode) => {
    const list = nodeBadges(s, board, t.node, input.changes);
    const effect = effectBadge(t.node);
    if (effect) list.push(effect);
    const ways = branches.get(t.node.id) ?? 0;
    // Collapsed: `▸N` counts only steps no open path still reaches (`▸` alone when every
    // child stays visible through another branch). Expanded: `N路` = number of ways out.
    if (collapsed(t.node) && ways) list.push({ text: t.hidden ? `▸${t.hidden}` : '▸', tone: 'branch' });
    else if (ways > 1) list.push({ text: `${ways}路`, tone: 'branch' });
    const blocked = blockedMerges.get(t.node.id);
    if (blocked) list.push({ text: `汇入${blocked}`, tone: 'branch' });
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
      border: isSel ? 'selected' : planned ? 'planned' : drift(s, board, t.node) === 'missing' ? 'error' : 'border',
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
        // Other ways into this step (merges) are named on the same link line: `▼ 已提交 · 也来自 B`.
        const also = merges
          .filter((e) => e.target === t.node.id)
          .map((e) => label(byId.get(e.source)!));
        links.push({
          x: indent + 1,
          y,
          guard: link.guard,
          active:
            t.node.id === selected ||
            t.parent.node.id === selected ||
            merges.some((e) => e.target === t.node.id && e.source === selected),
          text: [link.label, also.length ? `也来自 ${also.join('、')}` : ''].filter(Boolean).join(' · ') || undefined,
        });
        y += 1;
      } else if (i) y += 1;
      const w = Math.max(drift(s, board, t.node) ? DRIFT_MIN_W : 12, Math.min(VW - indent, contentOf(t) + 4));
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

  // Wide: left-to-right tree. Each leaf takes one slot; a parent sits on its first normal
  // child's row. A parent whose only children are guards keeps a row of its own, and the
  // guards leave from below it through a dashed elbow.
  let slot = 0;
  const assign = (t: TreeNode) => {
    if (!t.children.length) {
      t.slot = slot++;
      return;
    }
    // Children are ordered normal-first, so only a guard-only parent lacks a normal first child.
    const guardOnly = t.children.every((c) => c.guard);
    if (guardOnly) t.slot = slot++;
    t.children.forEach((c, i) => {
      assign(c.tree);
      if (!i && !guardOnly) t.slot = c.tree.slot;
    });
  };
  roots.forEach(assign);
  const depths = Math.max(...all.map((t) => t.depth)) + 1;
  const colW = Array.from({ length: depths }, (_, d) =>
    clamp(
      Math.max(...all.filter((t) => t.depth === d).map(contentOf)) + 4,
      all.some((t) => t.depth === d && drift(s, board, t.node)) ? DRIFT_MIN_W : 12,
      32,
    ),
  );
  const labelW = Array.from({ length: depths }, (_, d) =>
    Math.min(24, Math.max(0, ...all.filter((t) => t.depth === d + 1 && t.parent).map((t) => {
      const link = t.parent!.children.find((c) => c.tree === t);
      return link?.label ? textWidth(link.label) : 0;
    }))),
  );
  // Room for `─┬─` + label + `──▶`: trunk at +1, label after one rule cell, arrow before the card.
  const gaps = labelW.map((w) => (w ? 7 + w : 5));
  const total = () => colW.reduce((a, b) => a + b, 0) + gaps.slice(0, depths - 1).reduce((a, b) => a + b, 0);
  for (const cap of [14, 8, 4, 0])
    for (let d = 0; d < depths - 1 && total() > VW; d++) gaps[d] = Math.min(gaps[d], cap ? 7 + cap : 5);
  const colMin = colW.map((_, d) => (all.some((t) => t.depth === d && drift(s, board, t.node)) ? DRIFT_MIN_W : 12));
  for (;;) {
    if (total() <= VW) break;
    const free = colW.map((w, d) => (w > colMin[d] ? w : -1));
    const widest = Math.max(...free);
    if (widest < 0) break;
    colW[free.indexOf(widest)]--;
  }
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
    // The trunk meets the parent row only when some child sits on it (a normal first child).
    const reachesParentRow = first <= py;
    if (!reachesParentRow) {
      // Guard-only parent: a dashed drop from the card's right edge down to the first guard.
      const tone: Tone = activeParent ? 'edgeActive' : 'edge';
      buf.line(trunk, py, '╮', tone);
      for (let y = py + 1; y < first; y++) buf.line(trunk, y, '┆', tone);
    }
    t.children.forEach((c) => {
      const y = rowOf(c.tree);
      const tone: Tone = activeParent || c.tree.node.id === selected ? 'edgeActive' : 'edge';
      let arms = 'r';
      if (y > first || (!reachesParentRow && y === first)) arms += 'u';
      if (y < last) arms += 'd';
      if (y === py) arms += 'l';
      let glyph = glyphFor(arms);
      if (glyph === '╰' && !c.guard) glyph = '└';
      buf.line(trunk, y, glyph, tone);
      const tx = c.tree.card!.x;
      for (let x = trunk + 1; x < tx - 1; x++) buf.line(x, y, c.guard ? '┄' : '─', tone);
      buf.put(tx - 1, y, '▶', tone, 1);
      labels.push({ points: [[trunk, y], [tx - 1, y]], dashed: c.guard, active: tone === 'edgeActive', label: c.label });
    });
  }
  // Merge edges: a second way into a step that already has a parent. They run from the
  // source's right edge to a channel just left of the target, then in with `▶`.
  // Drawn only when the path is free of other cards; otherwise the target shows `汇入N`
  // (computed before the cards are painted, see blockedMerges).
  const mergeRoutes = planMerges(merges, all, selected, blockedMerges);
  for (const r of mergeRoutes) paintRoute(buf, r);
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

/**
 * Card ids in the work scene. Modules are keyed by identity, not position, so a focused
 * module stays the same module when the server reorders `touched_modules`:
 * `module:<run>:<board>:<node>` (each part URI-encoded), with `#<n>` from the second
 * occurrence of the same (board, node) within one run.
 */
export const workCardId = {
  run: (id: string) => `run:${id}`,
  phase: (i: number) => `phase:${i}`,
  module: (runId: string, boardId: string, nodeId: string, occurrence = 1) =>
    `module:${encodeURIComponent(runId)}:${encodeURIComponent(boardId)}:${encodeURIComponent(nodeId)}` +
    (occurrence > 1 ? `#${occurrence}` : ''),
  expand: 'expand_spans',
} as const;

export function buildWorkScene(input: WorkSceneInput): CanvasScene {
  const VW = Math.max(1, input.viewportWidth);
  const VH = Math.max(1, input.viewportHeight);
  const runs: Run[] = input.runs;
  if (!runs.length)
    return messageScene('work', VW, VH, '尚无运行记录', '在项目中启动 Claude Code 或 Codex，工作阶段会在这里更新');
  // What is shown (the selected run and phase) is separate from what the keyboard is on
  // (focusedId). Moving onto another run pill only focuses it; Enter or a click shows it.
  const run = runs.find((r) => r.id === input.selectedRunId) ?? runs[0];
  const phases = run.phases ?? [];
  const modules = run.touched_modules ?? [];
  const spans = run.spans ?? [];
  const selPhase = clamp(input.selectedPhaseIndex, 0, Math.max(0, phases.length - 1));
  const wrapW = Math.max(24, VW);

  // 1. Every card id and its target, before anything is drawn, so focus can be resolved.
  type Slot = { id: string; target: HitTarget };
  const runSlots: Slot[] = runs.map((r) => ({ id: workCardId.run(r.id), target: { kind: 'run', id: r.id } }));
  const phaseSlots: Slot[] = phases.map((_, i) => ({ id: workCardId.phase(i), target: { kind: 'phase', index: i } }));
  const seen = new Map<string, number>();
  const moduleSlots: Slot[] = modules.map((m, i) => {
    const key = `${m.board_id}\u0000${m.node_id}`;
    const occ = (seen.get(key) ?? 0) + 1;
    seen.set(key, occ);
    return {
      id: workCardId.module(run.id, m.board_id, m.node_id, occ),
      target: { kind: 'module', board_id: m.board_id, node_id: m.node_id, index: i },
    };
  });
  const ids = new Set([...runSlots, ...phaseSlots, ...moduleSlots].map((x) => x.id).concat(workCardId.expand));
  // 2. Effective focus: the requested card if it still exists; otherwise the shown phase
  //    (clamped), otherwise the shown run. Never an arbitrary first card.
  const fallback = phases.length ? workCardId.phase(selPhase) : workCardId.run(run.id);
  const focused = input.focusedId && ids.has(input.focusedId) ? input.focusedId : fallback;

  const cards: CanvasCard[] = [];
  const hits: WorldHit[] = [];
  type Draw = (buf: CellBuffer) => void;
  const draws: Draw[] = [];
  const add = (id: string, x: number, y: number, width: number, height: number, target: HitTarget, col: number, row: number) => {
    cards.push({ id, x, y, width, height, col, row, neighbors: {} });
    hits.push({ x, y, width, height, target });
  };
  let maxX = 0;

  /**
   * A one-line pill. Shown items use the filled style; the keyboard focus gets `▸ … ◂` in
   * place of the brackets (same width), so focus is visible in plain text too and the two
   * can sit on different pills.
   */
  const pill = (buf: CellBuffer, x: number, y: number, w: number, text: string, opts: { shown: boolean; focus: boolean; tone: Tone; lead?: Badge }) => {
    const frame: Tone = opts.focus ? 'selected' : opts.shown ? 'pillActive' : 'muted';
    const body: Tone = opts.shown ? 'pillActive' : opts.tone;
    buf.text(x, y, opts.focus ? '▸' : '[', frame);
    let cx = x + 1;
    buf.put(cx++, y, ' ', opts.shown ? 'pillActive' : undefined, 1);
    if (opts.lead) {
      cx += buf.text(cx, y, opts.lead.text, opts.shown ? 'pillActive' : opts.lead.tone);
      buf.put(cx++, y, ' ', opts.shown ? 'pillActive' : undefined, 1);
    }
    cx += buf.text(cx, y, text, body, x + w - 2 - cx);
    while (cx < x + w - 1) buf.put(cx++, y, ' ', opts.shown ? 'pillActive' : undefined, 1);
    buf.text(x + w - 1, y, opts.focus ? '◂' : ']', frame);
  };

  // Run selector pills, wrapped to the viewport width.
  let x = 0,
    y = 0;
  runs.forEach((r, i) => {
    const st = statusOf(r.status);
    const text = fitText(`${r.harness} · ${r.title}`, 30);
    const w = textWidth(text) + textWidth(st.text) + 5;
    if (x && x + w > wrapW) {
      x = 0;
      y++;
    }
    const px = x,
      py = y,
      id = runSlots[i].id;
    draws.push((buf) => pill(buf, px, py, w, text, { shown: r.id === run.id, focus: id === focused, tone: 'pill', lead: st }));
    add(id, px, py, w, 1, runSlots[i].target, i, 0);
    maxX = Math.max(maxX, x + w);
    x += w + 1;
  });

  // Horizontal phase track: boxed phases joined by `──▶`. The shown phase is bold; the
  // keyboard focus, when it is on a different phase, gets a dashed frame of the same size.
  y += 2;
  const trackY = y;
  if (!phases.length) draws.push((buf) => buf.text(0, trackY + 1, '等待首个工作阶段', 'muted'));
  const phaseBoxes = phases.map((p, i) => {
    const st = statusOf(p.status);
    const name = `${circled(i)} ${PHASE_NAMES[p.kind] ?? p.title}`;
    const minW = textWidth(`${name} ${st.text}`) + 6;
    return { st, name, minW, w: clamp(textWidth(p.summary || '') + 4, minW, 26) };
  });
  let trackW = phaseBoxes.reduce((sum, box) => sum + box.w, 0) + Math.max(0, phases.length - 1) * 3;
  while (trackW > VW) {
    let widest: (typeof phaseBoxes)[number] | undefined;
    for (const box of phaseBoxes)
      if (box.w > box.minW && (!widest || box.w > widest.w)) widest = box;
    if (!widest) break; // The titles alone don't fit; keep them intact and let the camera pan.
    widest.w--;
    trackW--;
  }
  x = 0;
  phases.forEach((p, i) => {
    const { st, name, w } = phaseBoxes[i];
    const px = x,
      shown = i === selPhase,
      focus = phaseSlots[i].id === focused;
    draws.push((buf) => {
      const style: BoxStyle = shown ? 'bold' : focus ? 'dashed' : 'round';
      const tone: Tone = shown || focus ? 'selected' : 'border';
      drawBox(buf, px, trackY, w, 3, style, tone);
      buf.put(px + 2, trackY, ' ', undefined, 1);
      const used = buf.text(px + 3, trackY, name, shown || focus ? 'title' : undefined);
      buf.put(px + 3 + used, trackY, ' ', undefined, 1);
      buf.text(px + 4 + used, trackY, st.text, st.tone);
      buf.put(px + 4 + used + textWidth(st.text), trackY, ' ', undefined, 1);
      // Focus on the shown phase: `▸` marks it inside the bold box.
      if (focus) buf.put(px + 1, trackY + 1, '▸', 'selected', 1);
      const summary = p.summary || p.title;
      if (summary) buf.text(px + 2, trackY + 1, fitText(summary, w - 4), 'muted', w - 4);
      if (i + 1 < phases.length) {
        buf.line(px + w, trackY + 1, '─', 'edge');
        buf.line(px + w + 1, trackY + 1, '─', 'edge');
        buf.put(px + w + 2, trackY + 1, '▶', 'edge', 1);
      }
    });
    add(phaseSlots[i].id, px, trackY, w, 3, phaseSlots[i].target, i, 1);
    x += w + 3;
    maxX = Math.max(maxX, x - 3);
  });

  // Use the spacer under the track for the shown phase, without moving any module pills.
  const headline = run.macro_summary || run.title;
  const phase = phases[selPhase];
  if (VH >= 12 && !input.spansExpanded && phase) {
    // Newer snapshots include macro phase detail even when the CLI model only lists summary.
    const detail = 'detail' in phase && typeof phase.detail === 'string' ? cleanText(phase.detail).trim() : '';
    const description = detail || cleanText(phase.summary || '').trim();
    if (description && description !== cleanText(headline).trim()) {
      const line = `当前阶段 · ${phase.title}：${description}`;
      draws.push((buf) => buf.text(0, trackY + 3, fitText(line, wrapW), 'muted', wrapW));
    }
  }
  y = trackY + 4;
  const headY = y;
  draws.push((buf) => buf.text(0, headY, fitText(headline, wrapW), 'title', wrapW));

  // Touched modules (jump to the map card) and the raw step toggle, wrapped.
  y += 1;
  const lead = modules.length ? `涉及模块 ${modules.length}` : '未关联地图模块';
  const leadY = y;
  draws.push((buf) => buf.text(0, leadY, lead, 'muted'));
  x = textWidth(lead) + 2;
  const pills: { slot: Slot; text: string; x: number; y: number; w: number; tone: Tone }[] = [];
  modules.forEach((m, i) => {
    const text = `${fitText(m.title, 20)} · ${m.span_count} 步`;
    const w = textWidth(text) + 4;
    if (x + w > wrapW) {
      x = 2;
      y++;
    }
    pills.push({ slot: moduleSlots[i], text, x, y, w, tone: 'pill' });
    x += w + 1;
  });
  const toggle = input.spansExpanded ? `▾ 收起 ${spans.length} 条明细` : `▸ 查看 ${spans.length} 条明细`;
  const toggleW = textWidth(toggle) + 4;
  if (x + toggleW > wrapW) {
    x = 2;
    y++;
  }
  pills.push({ slot: { id: workCardId.expand, target: { kind: 'expand_spans' } }, text: toggle, x, y, w: toggleW, tone: 'drill' });
  pills.forEach((p, i) => {
    draws.push((buf) => pill(buf, p.x, p.y, p.w, p.text, { shown: false, focus: p.slot.id === focused, tone: p.tone }));
    add(p.slot.id, p.x, p.y, p.w, 1, p.slot.target, i, 2 + p.y - leadY);
    maxX = Math.max(maxX, p.x + p.w);
  });
  y += 1;

  // Raw steps, only when expanded: one line per step, then its input / output summaries
  // (cleaned, wrapped to the width), indented under it.
  if (input.spansExpanded) {
    const inner = Math.max(8, wrapW - 6);
    for (const sp of spans) {
      const st = statusOf(sp.status);
      const sy = y++;
      draws.push((buf) => {
        buf.text(2, sy, st.text, st.tone);
        buf.text(4, sy, fitText(`${sp.tool_name} · ${sp.title}`, wrapW - 4), undefined, wrapW - 4);
      });
      for (const [tag, value] of [['输入', sp.input_summary], ['输出', sp.output_summary]] as const) {
        const text = cleanText(value ?? '').trim();
        if (!text) continue;
        wrapCells(`${tag} ${text}`, inner).forEach((line) => {
          const ly = y++;
          draws.push((buf) => buf.text(6, ly, line, 'muted', inner));
        });
      }
    }
  }

  const buf = new CellBuffer(Math.max(VW, maxX), Math.max(1, y));
  for (const d of draws) d(buf);

  // Bands top to bottom: runs, phases, modules + toggle. ←/→ walk a band in reading order
  // (wrapping lines included). ↑/↓ go to the nearest line above/below (inside the band, or
  // the closest line of the next band), then to the card on that line nearest in x.
  const band = (c: CanvasCard) => (c.id.startsWith('run:') ? 0 : c.id.startsWith('phase:') ? 1 : 2);
  const bands = [0, 1, 2].map((b) => cards.filter((c) => band(c) === b).sort((a, z) => a.y - z.y || a.x - z.x));
  const nearestX = (from: CanvasCard, line: CanvasCard[]) =>
    line.reduce<CanvasCard | undefined>(
      (best, c) => (!best || Math.abs(centerX(c) - centerX(from)) < Math.abs(centerX(best) - centerX(from)) ? c : best),
      undefined,
    );
  const lineAt = (list: CanvasCard[], y0: number) => list.filter((o) => o.y === y0);
  for (const c of cards) {
    const b = band(c);
    const list = bands[b];
    const i = list.indexOf(c);
    if (i > 0) c.neighbors.left = list[i - 1].id;
    if (i + 1 < list.length) c.neighbors.right = list[i + 1].id;
    let aboveY = -Infinity,
      belowY = Infinity;
    for (const o of list) {
      if (o.y < c.y && o.y > aboveY) aboveY = o.y;
      if (o.y > c.y && o.y < belowY) belowY = o.y;
    }
    let upLine = aboveY > -Infinity ? lineAt(list, aboveY) : undefined;
    let downLine = belowY < Infinity ? lineAt(list, belowY) : undefined;
    if (!upLine) {
      const prev = bands.slice(0, b).reverse().find((x) => x.length);
      if (prev) upLine = lineAt(prev, Math.max(...prev.map((o) => o.y)));
    }
    if (!downLine) {
      const next = bands.slice(b + 1).find((x) => x.length);
      if (next) downLine = lineAt(next, Math.min(...next.map((o) => o.y)));
    }
    const up = upLine && nearestX(c, upLine);
    const down = downLine && nearestX(c, downLine);
    if (up) c.neighbors.up = up.id;
    if (down) c.neighbors.down = down.id;
  }
  return makeScene('work', buf, cards, hits, focused);
}

/** Wraps cleaned text to `max` display cells per line, never splitting a grapheme. */
function wrapCells(text: string, max: number) {
  const lines: string[] = [];
  let cur = '',
    used = 0;
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)) {
    const w = textWidth(segment);
    if (!w) continue;
    if (used + w > max && cur) {
      lines.push(cur);
      cur = '';
      used = 0;
    }
    cur += segment;
    used += w;
  }
  if (cur) lines.push(cur);
  return lines;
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
