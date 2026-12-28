import { stripVTControlCharacters } from 'node:util';

// Always measure whole graphemes: a family, a flag or a base with accents is one cell group.
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
export const stripAnsi = (text: string) => stripVTControlCharacters(text);
const invisible = /[\p{Mark}\p{Cf}\p{Cc}]/gu;
const emoji = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\p{Emoji}\uFE0F|\u20e3/u;

function cells(cluster: string) {
  const cp = cluster.replace(invisible, '').codePointAt(0);
  if (cp === undefined) return 0;
  if (cp < 0x7f) return cluster.includes('\u20e3') ? 2 : 1;
  if (emoji.test(cluster)) return 2;
  // Wide/fullwidth ranges; ambiguous-width punctuation uses the terminal's default one cell.
  return (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f && !(cp >= 0x3248 && cp <= 0x324f)) ||
    (cp >= 0xa960 && cp <= 0xa97c) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6b) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x16fe0 && cp <= 0x18dff) ||
    (cp >= 0x1aff0 && cp <= 0x1b2ff) ||
    (cp >= 0x1f200 && cp <= 0x1f251) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
    ? 2
    : 1;
}

export function displayWidth(text: string) {
  const plain = stripAnsi(text);
  if (/^[ -~]*$/.test(plain)) return plain.length;
  let width = 0;
  for (const { segment } of segmenter.segment(plain)) width += cells(segment);
  return width;
}

// Layout is done before styling; never propagate escape sequences from project text.
export function truncateWidth(text: string, maxCols: number) {
  if (maxCols < 1) return '';
  const plain = stripAnsi(text);
  let used = 0,
    fit = 0;
  for (const { segment, index } of segmenter.segment(plain)) {
    used += cells(segment);
    if (used > maxCols) return plain.slice(0, fit) + '…';
    if (used < maxCols) fit = index + segment.length;
  }
  return plain;
}

export function wrapWidth(text: string, maxCols: number): string[] {
  if (maxCols < 1) return [''];
  const rows: string[] = [];
  for (const line of stripAnsi(text).split(/\r?\n/)) {
    let row = '',
      used = 0;
    for (const { segment } of segmenter.segment(line)) {
      const n = cells(segment);
      if (used && used + n > maxCols) {
        rows.push(row);
        row = '';
        used = 0;
      }
      row += n > maxCols ? '…' : segment;
      used += Math.min(n, maxCols);
    }
    rows.push(row);
  }
  return rows;
}

export function backspace(text: string) {
  const last = segmenter.segment(text).containing(text.length - 1);
  return last ? text.slice(0, last.index) : '';
}
