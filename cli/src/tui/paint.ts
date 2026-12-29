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
