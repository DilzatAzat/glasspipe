import { displayWidth, stripAnsi } from './width.js';

/**
 * CJK-aware 2D cell grid for the terminal canvas (docs/CONTRACT.md §8.4).
 *
 * Every cell holds one grapheme of width 1, the lead of a width-2 grapheme, or the
 * continuation of the cell to its left. Writing over either half of a wide glyph clears
 * both halves, so a border drawn next to Chinese text never ends up half-overwritten.
 */

export type Tone =
  | 'border'
  | 'selected'
  | 'planned'
  | 'badge'
  | 'ok'
  | 'error'
  | 'branch'
  | 'edge'
  | 'edgeActive'
  | 'label'
  | 'labelActive'
  | 'title'
  | 'muted'
  | 'pill'
  | 'pillActive'
  | 'drill';

/** Restrained palette: one bright accent for focus, everything else muted. */
const SGR: Record<Tone, string> = {
  border: '37',
  selected: '1;96',
  planned: '33',
  badge: '1;95',
  ok: '32',
  error: '1;31',
  branch: '33',
  edge: '90',
  edgeActive: '1;96',
  label: '90',
  labelActive: '96',
  title: '1;37',
  muted: '90',
  pill: '37',
  pillActive: '1;30;46',
  drill: '94',
};

type Cell = { ch: string; width: 1 | 2; tone?: Tone } | { cont: true; tone?: Tone };
const BLANK = ' ';
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/**
 * Project text is shown verbatim except for characters that would move the cursor or
 * reorder the line: control characters, bidi overrides and isolates, and tabs.
 */
export function cleanText(text: string) {
  return stripAnsi(text)
    .replace(/\t/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x1f\x7f-\x9f؜‎‏‪-‮⁦-⁩]/g, '');
}

/** Graphemes with their display width; zero-width clusters attach to nothing and are dropped. */
export function graphemes(text: string): { ch: string; width: 1 | 2 }[] {
  const out: { ch: string; width: 1 | 2 }[] = [];
  for (const { segment } of segmenter.segment(cleanText(text))) {
    const w = displayWidth(segment);
    if (w <= 0) continue;
    out.push({ ch: segment, width: w >= 2 ? 2 : 1 });
  }
  return out;
}

/** Truncates to `max` cells, ending with `…` when cut. Never splits a wide glyph. */
export function fitText(text: string, max: number) {
  if (max <= 0) return '';
  const parts = graphemes(text);
  const total = parts.reduce((n, p) => n + p.width, 0);
  if (total <= max) return parts.map((p) => p.ch).join('');
  let used = 0,
    out = '';
  for (const p of parts) {
    if (used + p.width > max - 1) break;
    out += p.ch;
    used += p.width;
  }
  return out + '…';
}

export const textWidth = (text: string) => graphemes(text).reduce((n, p) => n + p.width, 0);

export class CellBuffer {
  readonly width: number;
  readonly height: number;
  private rows: (Cell | undefined)[][];

  constructor(width: number, height: number) {
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    this.rows = Array.from({ length: this.height }, () => new Array<Cell | undefined>(this.width));
  }

  private inside(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  /** Clears whatever glyph owns (x, y), including the other half of a wide glyph. */
  private clear(x: number, y: number) {
    const row = this.rows[y];
    const cell = row[x];
    if (!cell) return;
    if ('cont' in cell) {
      row[x] = undefined;
      if (x > 0) row[x - 1] = undefined;
    } else {
      row[x] = undefined;
      if (cell.width === 2 && x + 1 < this.width) row[x + 1] = undefined;
    }
  }

  /** One grapheme at (x, y). A wide glyph that would not fit before the right edge is skipped. */
  put(x: number, y: number, ch: string, tone?: Tone, width: 1 | 2 = displayWidth(ch) >= 2 ? 2 : 1) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (!this.inside(x, y)) return;
    if (width === 2 && x + 1 >= this.width) return;
    this.clear(x, y);
    if (width === 2) this.clear(x + 1, y);
    this.rows[y][x] = { ch, width, tone };
    if (width === 2) this.rows[y][x + 1] = { cont: true, tone };
  }

  /** Writes text from (x, y), clipped to `max` cells (and the buffer edge). Returns cells used. */
  text(x: number, y: number, text: string, tone?: Tone, max = Infinity) {
    const limit = Math.min(max, this.width - x);
    let used = 0;
    for (const p of graphemes(text)) {
      if (used + p.width > limit) break;
      this.put(x + used, y, p.ch, tone, p.width);
      used += p.width;
    }
    return used;
  }

  /** Fills [x, x+w) × [y, y+h) with spaces so cards hide connectors routed behind them. */
  fill(x: number, y: number, w: number, h: number, tone?: Tone) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.put(x + i, y + j, BLANK, tone, 1);
  }

  get(x: number, y: number): string | undefined {
    if (!this.inside(x, y)) return undefined;
    const cell = this.rows[y][x];
    return cell && !('cont' in cell) ? cell.ch : undefined;
  }

  /** Glyph and tone at (x, y); undefined for empty cells and wide-glyph continuations. */
  peek(x: number, y: number): { ch: string; tone?: Tone } | undefined {
    if (!this.inside(x, y)) return undefined;
    const cell = this.rows[y][x];
    return cell && !('cont' in cell) ? { ch: cell.ch, tone: cell.tone } : undefined;
  }

  /** True when nothing (not even a space from a card fill) has been written at (x, y). */
  isEmpty(x: number, y: number) {
    return this.inside(x, y) && this.rows[y][x] === undefined;
  }

  /** Lets connectors merge (e.g. `─` crossing `│` becomes `┼`) instead of overwriting. */
  line(x: number, y: number, ch: string, tone: Tone) {
    const prev = this.get(x, y);
    const merged = prev ? mergeLine(prev, ch) : ch;
    const cell = this.inside(x, y) ? this.rows[y][x] : undefined;
    // Active (highlighted) edges win over dim ones at junctions.
    const keepTone = cell && !('cont' in cell) && cell.tone === 'edgeActive' ? 'edgeActive' : tone;
    this.put(x, y, merged, keepTone, 1);
  }

  /**
   * Renders the window [scrollX, scrollX+width) × [scrollY, scrollY+height). Always returns
   * exactly `height` lines of at most `width` cells; a wide glyph cut by the window edge
   * becomes a space.
   */
  render(opts: { width: number; height: number; scrollX: number; scrollY: number; color: boolean }) {
    const width = Math.max(0, Math.floor(opts.width));
    const height = Math.max(0, Math.floor(opts.height));
    const lines: string[] = [];
    for (let j = 0; j < height; j++) {
      const row = this.rows[opts.scrollY + j];
      // Visible cells first, then trim trailing blanks once: color and plain output end at
      // the same column, whatever style the trailing spaces had.
      const cells: { ch: string; tone?: Tone }[] = [];
      for (let i = 0; i < width; ) {
        const cell = row?.[opts.scrollX + i];
        if (!cell || 'cont' in cell || (cell.width === 2 && i + 1 >= width)) {
          // Empty, left half cut off by the window, or right half would overflow it.
          cells.push({ ch: BLANK });
          i++;
          continue;
        }
        cells.push({ ch: cell.ch, tone: cell.tone });
        i += cell.width;
      }
      while (cells.length && cells[cells.length - 1].ch === BLANK) cells.pop();
      let out = '',
        open: Tone | undefined;
      for (const c of cells) {
        const tone = c.ch === BLANK && !opts.color ? undefined : c.tone;
        if (opts.color && tone !== open) {
          if (open) out += '\x1b[0m';
          if (tone) out += `\x1b[${SGR[tone]}m`;
          open = tone;
        }
        out += c.ch;
      }
      if (opts.color && open) out += '\x1b[0m';
      lines.push(out);
    }
    return lines;
  }
}

// ---- Box drawing -------------------------------------------------------------------------------

export type BoxStyle = 'round' | 'bold' | 'dashed';
const BOX: Record<BoxStyle, { tl: string; tr: string; bl: string; br: string; h: string; v: string }> = {
  round: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
  bold: { tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃' },
  dashed: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '┄', v: '┆' },
};

/** Draws a w × h box and clears its inside. */
export function drawBox(buf: CellBuffer, x: number, y: number, w: number, h: number, style: BoxStyle, tone: Tone) {
  if (w < 2 || h < 2) return;
  const b = BOX[style];
  buf.fill(x, y, w, h);
  buf.put(x, y, b.tl, tone, 1);
  buf.put(x + w - 1, y, b.tr, tone, 1);
  buf.put(x, y + h - 1, b.bl, tone, 1);
  buf.put(x + w - 1, y + h - 1, b.br, tone, 1);
  for (let i = 1; i < w - 1; i++) {
    buf.put(x + i, y, b.h, tone, 1);
    buf.put(x + i, y + h - 1, b.h, tone, 1);
  }
  for (let j = 1; j < h - 1; j++) {
    buf.put(x, y + j, b.v, tone, 1);
    buf.put(x + w - 1, y + j, b.v, tone, 1);
  }
}

// ---- Connector merging -------------------------------------------------------------------------

// Each light/dashed line glyph as the set of directions it reaches (u, d, l, r).
const ARMS: Record<string, string> = {
  '─': 'lr', '│': 'ud', '╭': 'dr', '╮': 'dl', '╰': 'ur', '╯': 'ul',
  '├': 'udr', '┤': 'udl', '┬': 'dlr', '┴': 'ulr', '┼': 'udlr',
  '┌': 'dr', '┐': 'dl', '└': 'ur', '┘': 'ul',
};
const DASHED = new Set(['┄', '┆']);
const GLYPH: Record<string, string> = {
  lr: '─', ud: '│', dr: '╭', dl: '╮', ur: '╰', ul: '╯',
  udr: '├', udl: '┤', dlr: '┬', ulr: '┴', udlr: '┼',
};
const norm = (arms: string) => ['u', 'd', 'l', 'r'].filter((a) => arms.includes(a)).join('');
const ARROWS = new Set(['▶', '◀', '▼', '▲']);

/** Glyph for a cell reached in the given directions (any of `udlr`). */
export function glyphFor(arms: string, dashed = false) {
  const a = norm(arms);
  if (a === 'l' || a === 'r' || a === 'lr') return dashed ? '┄' : '─';
  if (a === 'u' || a === 'd' || a === 'ud') return dashed ? '┆' : '│';
  return GLYPH[a] ?? (dashed ? '┄' : '─');
}

/** Combines two connector glyphs drawn on the same cell into one junction glyph. */
export function mergeLine(prev: string, next: string) {
  if (prev === next) return next;
  // Arrowheads are never merged away.
  if (ARROWS.has(next)) return next;
  if (ARROWS.has(prev)) return prev;
  const a = ARMS[prev] ?? (prev === '┄' ? 'lr' : prev === '┆' ? 'ud' : undefined);
  const b = ARMS[next] ?? (next === '┄' ? 'lr' : next === '┆' ? 'ud' : undefined);
  if (a === undefined || b === undefined) return next;
  const arms = norm(a + b);
  // A dashed line crossing nothing else stays dashed.
  if (DASHED.has(next) && arms === (next === '┄' ? 'lr' : 'ud')) return next;
  return GLYPH[arms] ?? next;
}
