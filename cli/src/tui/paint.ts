// Text helpers shared by the map shell and the Git workbench. Layout is measured on plain
// text; tones are SGR codes applied last, so a project string can never inject a control.
import { displayWidth, stripAnsi, truncateWidth, wrapWidth } from './width.js';

export type Line = { text: string; tone?: string };
export const cyan = '1;36',
  dim = '90',
  green = '32',
  red = '31',
  selected = '1;30;46',
  gold = '33';
export const line = (text: string, tone?: string): Line => ({ text, tone });
// Project data (including diff and tool output) is text, never terminal control input.
export function clean(s: string) {
  return stripAnsi(s)
    .replace(/\t/g, '  ')
    .replace(/[\x00-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, ' ');
}
export const fit = (s: string, width: number) => truncateWidth(clean(s), width);
export const wrap = (s: string, width: number, tone?: string) =>
  wrapWidth(clean(s), width).map((t) => line(t, tone));
export const clamp = (n: number, end: number) => Math.max(0, Math.min(n, end));
export function paint(value: string, tone: string | undefined, color: boolean) {
  return color && tone ? `\x1b[${tone}m${value}\x1b[0m` : value;
}
export function pad(value: string, width: number, fill = ' ') {
  const text = fit(value, width);
  return text + fill.repeat(Math.max(0, width - displayWidth(text)));
}
/** `left` then `right` flush to the edge of `width`; the left side gives way first. */
export function spread(left: string, right: string, width: number) {
  const r = fit(right, Math.max(0, width - 1));
  const room = width - displayWidth(r);
  if (!r || room < 2) return pad(left, width);
  return pad(left, room - 1) + ' ' + r;
}

// ---- Segmented lines: one row of text in several tones (Git workbench, diffs) ----
/** A run of text in one tone. Text is cleaned when the segment is built. */
export type Seg = { text: string; tone?: string };
/** A row of segments; `fill` paints the padding up to the full width (diff line backgrounds). */
export type Rich = { segs: Seg[]; fill?: string; rule?: string };
export const seg = (text: string, tone?: string): Seg => ({ text: clean(text), tone });
export const rich = (text: string, tone?: string, fill?: string): Rich => ({ segs: [seg(text, tone)], fill });
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
export const clusters = (text: string) => Array.from(graphemes.segment(text), (g) => g.segment);
export const segsWidth = (segs: Seg[]) => segs.reduce((n, s) => n + displayWidth(s.text), 0);
export const segsText = (segs: Seg[]) => segs.map((s) => s.text).join('');

/** At most `width` cells; anything cut ends with `…`. Never splits a wide character. */
export function fitSegs(segs: Seg[], width: number): Seg[] {
  if (width < 1) return [];
  if (segsWidth(segs) <= width) return segs;
  const out: Seg[] = [];
  let used = 0;
  for (const s of segs) {
    let text = '';
    for (const c of clusters(s.text)) {
      const n = displayWidth(c);
      if (used + n > width - 1) {
        if (text) out.push({ text, tone: s.tone });
        out.push({ text: '…', tone: s.tone });
        return out;
      }
      text += c;
      used += n;
    }
    if (text) out.push({ text, tone: s.tone });
  }
  return out;
}

/** Splits a row into rows of at most `width` cells, keeping each segment's tone. */
export function wrapSegs(segs: Seg[], width: number): Seg[][] {
  if (width < 1) return [[]];
  const rows: Seg[][] = [[]];
  let used = 0;
  for (const s of segs)
    for (const c of clusters(s.text)) {
      let n = displayWidth(c);
      let text = c;
      if (n > width) {
        text = '…';
        n = 1;
      }
      if (used && used + n > width) {
        rows.push([]);
        used = 0;
      }
      const row = rows.at(-1)!;
      const last = row.at(-1);
      if (last && last.tone === s.tone) last.text += text;
      else row.push({ text, tone: s.tone });
      used += n;
    }
  return rows;
}

/** Exactly `width` cells: the segments, then padding in the fill tone. Plain text without color. */
export function paintSegs(segs: Seg[], width: number, color: boolean, fill?: string) {
  const shown = fitSegs(segs, width);
  const rest = Math.max(0, width - segsWidth(shown));
  return shown.map((s) => paint(s.text, s.tone, color)).join('') + paint(' '.repeat(rest), rest ? fill : undefined, color);
}
