// V1.5 Git workbench and file tree: what the terminal draws. Layout is measured on plain
// text and painted last; every clickable area is recorded in screen coordinates.
// T-1230-05: Lazygit-style rounded panels: status, files, branches and commits stacked on the
// left, one full-height preview on the right; a single column when the terminal is small.
import type { Key } from './input.js';
import {
  fileCode,
  fileMark,
  filePath,
  fullyStaged,
  gitBadge,
  gitTabLabels,
  gitTabs,
  hasWorkingChange,
  lineStats,
  fileKey,
  moduleTitle,
  treeMark,
  type GitTab,
  type Rect,
} from './git.js';
import type { ModuleRef } from './model.js';
import {
  clamp,
  clean,
  clusters,
  cyan,
  dim,
  fitSegs,
  gold,
  green,
  line,
  paint,
  paintSegs,
  red,
  rich,
  seg,
  segsText,
  segsWidth,
  selected,
  spread,
  wrap,
  wrapSegs,
  type Line,
  type Rich,
  type Seg,
} from './paint.js';
import type { State } from './state.js';
import { displayWidth } from './width.js';

const top = 2;
const modulesText = (s: State, modules: ModuleRef[] = []) =>
  [...new Set(modules.map((m) => moduleTitle(s.data.boards, m)))].join(' · ');

// ---- tones of the workbench ----
const focusBorder = '1;32',
  restBorder = '90',
  focusTitle = '1;32',
  hashTone = '33',
  fileHead = '1;33',
  hunk = '36',
  // Whole diff lines: white on dark red / dark green; the changed words brighter on top.
  delLine = '37;48;5;52',
  addLine = '37;48;5;22',
  delWord = '1;97;48;5;124',
  addWord = '1;97;48;5;28',
  bar = '1;97;44',
  magenta = '35';

// ---- rich diff ----
/** Lines longer than this skip grapheme-level work: sliced linearly, tinted as a whole. */
export const LONG_LINE = 4000;
/** Common prefix and suffix of a removed and an added line, in whole graphemes. */
function changedSpan(a: string, b: string) {
  const x = clusters(a),
    y = clusters(b);
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  return {
    a: [x.slice(0, start).join(''), x.slice(start, x.length - end).join(''), x.slice(x.length - end).join('')],
    b: [y.slice(0, start).join(''), y.slice(start, y.length - end).join(''), y.slice(y.length - end).join('')],
  };
}
function wordLine(sign: string, parts: string[], base: string, word: string): Rich {
  const [head, mid, tail] = parts;
  // Nothing in common: the line tone alone says more than a fully highlighted word.
  const highlight = mid && (head || tail);
  return {
    segs: [seg(sign + head, base), ...(mid ? [seg(mid, highlight ? word : base)] : []), ...(tail ? [seg(tail, base)] : [])],
    fill: base,
  };
}

/**
 * The path a `diff --git a/X b/Y` header names. Paths may themselves contain ` b/`, so the
 * header is matched against known paths (`files_changed`, the previewed file) first; a
 * header with equal halves is split in the middle; anything else is shown as Git wrote it.
 */
export function headerPath(header: string, known: string[] = []) {
  const rest = header.slice('diff --git '.length);
  // 1. A known path that fills both halves exactly.
  const exact = known.find((p) => rest === `a/${p} b/${p}`);
  if (exact !== undefined) return exact;
  // 2. A rename between two known paths: `a/<old> b/<new>` with both sides known, and only
  // one such pair. A path that merely ends the header (e.g. `bar.ts` inside
  // `a/foo b/bar.ts b/foo b/bar.ts`) is not enough: it may be the tail of a longer name.
  const pairs = [
    ...new Set(
      known.filter((p) => {
        if (!rest.startsWith('a/') || !rest.endsWith(` b/${p}`)) return false;
        return known.includes(rest.slice(2, rest.length - ` b/${p}`.length));
      }),
    ),
  ];
  if (pairs.length === 1) return pairs[0];
  // `a/P b/P` with the same P on both sides (no rename): "a/" + P + " b/" + P, so the
  // length fixes P and the halves must match exactly. Anything else stays as Git wrote it.
  if (rest.startsWith('a/') && (rest.length - 5) % 2 === 0) {
    const n = (rest.length - 5) / 2;
    const left = rest.slice(2, 2 + n);
    if (n > 0 && rest.slice(2 + n) === ` b/${left}`) return left;
  }
  return rest;
}

/**
 * A unified diff as tinted rows. A small state machine walks it: outside a hunk only file
 * headers and Git bookkeeping lines are recognised; inside an `@@` hunk every line is body
 * text decided by its first character, so `---`, `+++` or `-- comment` are never mistaken for
 * headers or dropped. Each iteration consumes at least one line.
 *
 * File headers are gold with a rule, `@@` cyan, removed lines on dark red, added lines on dark
 * green. A run of removed lines directly followed by the same number of added lines is a
 * modification: the changed part of each pair is highlighted.
 */
export function richDiff(text: string, known: string[] = []): Rich[] {
  const lines = (text || '').split('\n').map(clean);
  if (lines.length && lines.at(-1) === '') lines.pop();
  if (!lines.length) return [rich('没有差异', dim)];
  const out: Rich[] = [];
  let inHunk = false;
  // Lines left in the current hunk per side; a hunk header without counts falls back to
  // "until the next header", which is also what a truncated diff needs.
  let oldLeft = Infinity,
    newLeft = Infinity;
  const body = (t: string) => t === '' || ' -+\\'.includes(t[0]);
  let i = 0;
  while (i < lines.length) {
    const t = lines[i];
    if (!inHunk || oldLeft <= 0 && newLeft <= 0 || !body(t)) {
      inHunk = false;
      if (t.startsWith('diff --git ')) {
        if (out.length) out.push(rich(''));
        out.push({ segs: [seg(headerPath(t, known), fileHead), seg(' ')], rule: gold });
      } else if (t.startsWith('@@')) {
        const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(t);
        oldLeft = m ? Number(m[1] ?? 1) : Infinity;
        newLeft = m ? Number(m[2] ?? 1) : Infinity;
        inHunk = true;
        out.push(rich(t, hunk));
      } else if (/^(index |--- |\+\+\+ )/.test(t)) {
        // Git's own bookkeeping outside a hunk: the header above already names the file.
      } else {
        // Mode, rename and binary notes, or text past the end of a hunk: shown dimmed, never dropped.
        out.push(rich(t, dim));
      }
      i++;
      continue;
    }
    // Inside a hunk: decide by the first character only.
    const sign = t[0];
    if (sign === '-') {
      let j = i;
      while (j < lines.length && lines[j][0] === '-' && oldLeft > 0) {
        j++;
        oldLeft--;
      }
      let k = j;
      while (k < lines.length && lines[k][0] === '+' && newLeft > 0) {
        k++;
        newLeft--;
      }
      const removed = lines.slice(i, j),
        added = lines.slice(j, k);
      const short = [...removed, ...added].every((l) => l.length <= LONG_LINE);
      if (removed.length && removed.length === added.length && short) {
        const pairs = removed.map((r, n) => changedSpan(r.slice(1), added[n].slice(1)));
        for (const p of pairs) out.push(wordLine('-', p.a, delLine, delWord));
        for (const p of pairs) out.push(wordLine('+', p.b, addLine, addWord));
      } else {
        for (const r of removed) out.push(rich(r, delLine, delLine));
        for (const a of added) out.push(rich(a, addLine, addLine));
      }
      i = Math.max(k, i + 1);
      continue;
    }
    if (sign === '+') {
      out.push(rich(t, addLine, addLine));
      newLeft--;
    } else if (sign === '\\') out.push(rich(t, dim));
    else {
      out.push(rich(t));
      oldLeft--;
      newLeft--;
    }
    i++;
  }
  return out;
}
/**
 * Wraps one long single-tone segment in one linear pass. Runs of printable ASCII are sliced
 * (one cell per character); anything else is measured grapheme by grapheme, so a wide
 * character is never split and one CJK character does not send the whole line to the slow
 * path. Never loops: a width under 1 yields no rows.
 */
function wrapLong(text: string, tone: string | undefined, width: number): Seg[][] {
  if (width < 1) return [];
  const rows: Seg[][] = [];
  let row = '',
    used = 0;
  const flush = () => {
    rows.push([{ text: row, tone }]);
    row = '';
    used = 0;
  };
  const ascii = /[ -~]+/y;
  let i = 0;
  while (i < text.length) {
    ascii.lastIndex = i;
    const m = ascii.exec(text);
    // A run that stops before a non-ASCII character leaves its last character to the
    // grapheme scanner: it may be the base of a cluster (`1` + U+FE0F + U+20E3, `e` + U+0301).
    const end = m ? i + m[0].length : i;
    const take = m ? (end < text.length ? m[0].length - 1 : m[0].length) : 0;
    if (take > 0) {
      // Fill the current row, then whole rows straight from the run.
      let run = m![0].slice(0, take);
      i += run.length;
      while (run.length) {
        const fill = Math.min(width - used, run.length);
        row += run.slice(0, fill);
        used += fill;
        run = run.slice(fill);
        if (used === width) flush();
      }
      continue;
    }
    // One grapheme starting here. Never slice through a surrogate pair, and widen the window
    // until at least 3 clusters (or end of string) are seen so a truncated tail cannot split
    // a long ZWJ or combining sequence across the boundary.
    let span = 16;
    const windowEnd = (n: number) => {
      let sEnd = Math.min(text.length, i + n);
      if (sEnd < text.length && (text.charCodeAt(sEnd - 1) & 0xfc00) === 0xd800) sEnd++;
      return sEnd;
    };
    let sliceEnd = windowEnd(span);
    let parts = clusters(text.slice(i, sliceEnd));
    while (parts.length < 3 && sliceEnd < text.length) {
      span *= 2;
      sliceEnd = windowEnd(span);
      parts = clusters(text.slice(i, sliceEnd));
    }
    const g = parts[0];
    i += g.length;
    let n = displayWidth(g);
    let piece = g;
    if (n > width) {
      piece = '…';
      n = 1;
    }
    if (used && used + n > width) flush();
    row += piece;
    used += n;
    if (used === width) flush();
  }
  if (row || !rows.length) flush();
  return rows;
}
/** Rich rows wrapped to `width`; a tinted line keeps its tint on every wrapped row. */
function wrapRich(rows: Rich[], width: number): Rich[] {
  if (width < 1) return [];
  const out: Rich[] = [];
  for (const r of rows) {
    if (r.rule) {
      // A file header: the path, then a rule to the edge.
      const segs = fitSegs(r.segs, width);
      out.push({ segs: [...segs, seg('─'.repeat(Math.max(0, width - segsWidth(segs))), r.rule)] });
    } else if (r.segs.length === 1 && r.segs[0].text.length > LONG_LINE) {
      for (const segs of wrapLong(r.segs[0].text, r.segs[0].tone, width)) out.push({ segs, fill: r.fill });
    } else for (const segs of wrapSegs(r.segs, width)) out.push({ segs, fill: r.fill });
  }
  return out;
}
/**
 * Parsed and wrapped diffs, keyed by preview, width and known paths: a least-recently-used
 * cache of at most DIFF_CACHE entries and DIFF_CACHE_ROWS wrapped rows in total.
 */
const DIFF_CACHE = 16,
  DIFF_CACHE_ROWS = 200_000;
const diffCache = new Map<string, { text: string; rows: Rich[] }>();
let diffCacheRows = 0;
export function diffRows(key: string, text: string, width: number, known: string[] = []): Rich[] {
  if (width < 1) return [];
  const id = `${key}\n${width}\n${known.join('\n')}`;
  const hit = diffCache.get(id);
  if (hit && hit.text === text) {
    // A hit becomes the most recently used entry.
    diffCache.delete(id);
    diffCache.set(id, hit);
    return hit.rows;
  }
  if (hit) {
    diffCache.delete(id);
    diffCacheRows -= hit.rows.length;
  }
  const rows = wrapRich(richDiff(text, known), width);
  while (diffCache.size && (diffCache.size >= DIFF_CACHE || diffCacheRows + rows.length > DIFF_CACHE_ROWS)) {
    const [oldest, entry] = diffCache.entries().next().value!;
    diffCache.delete(oldest);
    diffCacheRows -= entry.rows.length;
  }
  diffCache.set(id, { text, rows });
  diffCacheRows += rows.length;
  return rows;
}
/** Entries and rows held by the diff cache (for tests). */
export const diffCacheSize = () => ({ entries: diffCache.size, rows: diffCacheRows });
const fromLines = (lines: Line[]): Rich[] => lines.map((l) => rich(l.text, l.tone));

// ---- 1st row below the tabs ----
export function gitContext(s: State, width: number, color: boolean) {
  const g = s.git;
  g.tabs = [];
  let text = '',
    x = 0;
  for (const tab of gitTabs) {
    const label = `[${gitTabLabels[tab]}]`;
    const size = displayWidth(label);
    const gap = x ? 1 : 0;
    if (x + gap + size > width) break;
    text += ' '.repeat(gap);
    x += gap;
    g.tabs.push({ x, y: 1, width: size, height: 1, tab });
    text += paint(label, tab === g.tab ? selected : dim, color);
    x += size;
  }
  const st = g.status;
  // Out-of-date status blocks writes from every panel, so say it whichever panel has focus.
  const stale = st && s.gitStale ? '刷新失败，数据可能过期 · ' : g.stale[g.tab] ? '列表可能已过期，正在刷新 · ' : '';
  const counts =
    g.tab === 'changes'
      ? st?.is_git
        ? `已暂存 ${st.staged_count} · 未暂存 ${st.unstaged_count} · 新文件 ${st.untracked_count}`
        : ''
      : g.tab === 'branches'
        ? g.branches?.is_git
          ? `${g.branches.branches.length} 个分支 · ${g.branches.worktrees.length} 个工作树`
          : ''
        : g.log?.is_git
          ? `最近 ${g.log.commits.length} 条提交`
          : '';
  const summary = stale + counts;
  const room = Math.max(0, width - x);
  return text + paint(spread('', summary, room), stale ? gold : dim, color);
}

// ---- left panels: each a list of rows, or a message when there is nothing to list ----
/**
 * One list row. `format` builds its text for a width and runs only for visible rows, so a
 * list of thousands of files costs the same as a screenful. `key` names what the row shows
 * (file and its state, branch and HEAD, commit hash): a click is only acted on while the
 * current data still has that key at that row.
 */
type Item = { index: number; key: string; format: (width: number) => { segs: Seg[]; check: boolean } };
type Listing = { items: Item[]; message?: Rich[] };

const notGit = () => [rich('当前项目不是 Git 仓库', cyan), rich('在项目目录运行 git init 后，这里会显示改动、分支和提交。', dim)];
/** Cells a checkbox row needs before `[ ]` is clickable: the box and two of the path. */
const CHECK_MIN = 3 + 1 + 1 + 1 + 2;

function listing(s: State, tab: GitTab): Listing {
  const g = s.git;
  if (tab === 'changes') {
    const st = g.status;
    if (!st) return { items: [], message: [rich(g.errors.changes ?? '正在读取 Git 状态…', g.errors.changes ? gold : dim)] };
    if (!st.is_git) return { items: [], message: notGit() };
    if (!st.files.length) return { items: [], message: [rich('✓ 工作区干净', green), rich('没有未提交的改动', dim)] };
    return {
      items: s.gitChanges.map((r, index) => {
        if (r.kind === 'group')
          return {
            index,
            key: `${r.key}|${r.files.map((x) => fileKey(x.path, x)).join(',')}`,
            format: () => ({ segs: [seg('── ', dim), seg(`◆ ${r.title} (${r.files.length})`, magenta)], check: false }),
          };
        const f = r.file;
        return {
          index,
          key: fileKey(r.key, f),
          format: (width: number) => {
            const tone = f.untracked ? red : fullyStaged(f) ? green : gold;
            const stats = lineStats(f);
            const left: Seg[] = [seg(`${fileMark(f)} `, fullyStaged(f) ? green : f.staged ? gold : dim), seg(fileCode(f), tone), seg(` ${filePath(f)}`)];
            // Line counts give way first: the box and the path must stay readable.
            // `[ ] M ` is 6 cells; keep the counts only when 12 cells of the path still show.
            const withStats = stats && width - displayWidth(stats) - 1 >= 6 + 12;
            const room = withStats ? width - displayWidth(stats) - 1 : width;
            const shown = fitSegs(left, Math.max(1, room));
            const gap = Math.max(withStats ? 1 : 0, width - segsWidth(shown) - (withStats ? displayWidth(stats) : 0));
            // The path as drawn: after `[ ] M ` (6 cells), cut to fit. It must show at least one
            // real character, not only `…`, before `[ ]` may write.
            const drawn = segsText(shown).slice(`${fileMark(f)} ${fileCode(f)} `.length);
            const readable = /[^\s…]/u.test(drawn);
            return {
              segs: [...shown, ...(withStats ? [seg(' '.repeat(gap)), seg(`+${f.additions ?? 0}`, green), seg(` -${f.deletions ?? 0}`, red)] : [])],
              // Only a fully drawn `[ ]` next to an identifiable file is a button.
              check: width >= CHECK_MIN && readable,
            };
          },
        };
      }),
    };
  }
  if (tab === 'branches') {
    const b = g.branches;
    if (!b) return { items: [], message: [rich(g.errors.branches ?? '正在读取分支…', g.errors.branches ? gold : dim)] };
    if (!b.is_git) return { items: [], message: notGit() };
    if (!b.branches.length) return { items: [], message: [rich('还没有本地分支', dim)] };
    return {
      items: b.branches.map((br, index) => ({
        index,
        key: `b:${br.name}@${br.head}`,
        format: () => {
          const track = [br.ahead ? `↑${br.ahead}` : '', br.behind ? `↓${br.behind}` : ''].filter(Boolean).join(' ');
          return {
            segs: [
              seg(br.current ? '* ' : '  ', green),
              seg(br.name, br.current ? green : undefined),
              ...(br.current && !track ? [seg(' ✓', green)] : []),
              ...(track ? [seg(`  ${track}`, gold)] : []),
            ],
            check: false,
          };
        },
      })),
    };
  }
  const log = g.log;
  if (!log) return { items: [], message: [rich(g.errors.log ?? '正在读取提交历史…', g.errors.log ? gold : dim)] };
  if (!log.is_git) return { items: [], message: notGit() };
  if (!log.commits.length) return { items: [], message: [rich('还没有提交', dim)] };
  return {
    items: log.commits.map((c, index) => ({
      index,
      key: `c:${c.hash}`,
      format: (width: number) => {
        const tags = c.modules.length ? ` [${modulesText(s, c.modules)}]` : '';
        const time = c.relative_time;
        const left: Seg[] = [seg('○ ', cyan), seg(c.short_hash, hashTone), seg(` ${c.subject}`), ...(tags ? [seg(tags, magenta)] : [])];
        const room = width - displayWidth(time) - 1;
        const shown = room >= 12 ? fitSegs(left, room) : fitSegs(left, width);
        const gap = width - segsWidth(shown) - displayWidth(time);
        return { segs: room >= 12 ? [...shown, seg(' '.repeat(Math.max(1, gap))), seg(time, dim)] : shown, check: false };
      },
    })),
  };
}

/** Status line: ✓ project → branch ↑N ↓M, or the dirty counts, or a detached HEAD. */
function statusLine(s: State): Seg[] {
  const st = s.git.status;
  const name = clean(s.data.project_name || '项目');
  if (!st) return [seg(s.git.errors.changes ?? '正在读取 Git 状态…', dim)];
  if (!st.is_git) return [seg(`${name} · 不是 Git 仓库`, dim)];
  const branch = st.detached || !st.branch ? `分离 HEAD ${st.head?.slice(0, 7) ?? ''}`.trim() : st.branch;
  const dirty = st.unstaged_count + st.untracked_count;
  const out: Seg[] = [seg(dirty || st.staged_count ? '● ' : '✓ ', dirty || st.staged_count ? gold : green), seg(`${name} → `), seg(branch, st.detached ? gold : green)];
  if (st.ahead) out.push(seg(` ↑${st.ahead}`, gold));
  if (st.behind) out.push(seg(` ↓${st.behind}`, gold));
  if (dirty) out.push(seg(` ✎${dirty}`, gold));
  if (st.staged_count) out.push(seg(` ●${st.staged_count}`, green));
  if (s.gitStale) out.push(seg(' (过期)', gold));
  return out;
}

// ---- right pane: the selected item's preview ----
type Pane = { title: string; head?: Rich[]; body: Rich[] };

function cleanOverview(s: State): Rich[] {
  const st = s.git.status;
  const out: Rich[] = [];
  if (st?.is_git) {
    const branch = st.detached || !st.branch ? `分离 HEAD ${st.head?.slice(0, 7) ?? ''}` : st.branch;
    out.push({ segs: [seg('✓ ', green), seg('工作区干净，没有未提交的改动', green)] });
    out.push({ segs: [seg('⎇ ', dim), seg(branch, green), seg(st.head ? `  ·  最新提交 ${st.head.slice(0, 7)}` : '', dim)] });
  }
  const c = s.git.log?.commits[0];
  if (c) {
    out.push(rich(''));
    out.push({ segs: [seg('最新提交 ', dim), seg(c.short_hash, hashTone), seg(` ${c.subject}`)] });
    out.push(rich(`${c.author} · ${c.relative_time}`, dim));
    const modules = modulesText(s, c.modules);
    if (modules) out.push(rich(`模块：${modules}`, magenta));
    for (const f of c.files.slice(0, 8)) out.push(rich(`  ${f}`));
  }
  out.push(rich(''), rich('按 b 查看分支，按 l 查看提交历史', dim));
  return out;
}

function pane(s: State, width: number): Pane {
  const g = s.git;
  // Only a preview of what is selected now: an older file's or commit's diff is never shown
  // under the current title.
  const p = g.preview && g.preview.key === s.previewKey() ? g.preview : undefined;
  if (g.tab === 'changes') {
    const st = g.status;
    if (!st) return { title: '未暂存改动', body: [rich(g.errors.changes ?? '正在读取 Git 状态…', dim)] };
    if (!st.is_git) return { title: '仓库状态', body: notGit() };
    const row = s.gitChanges[g.index.changes];
    if (!row) return { title: '提交详情', body: cleanOverview(s) };
    if (row.kind === 'group')
      return {
        title: `模块 · ${row.title}`,
        head: [rich(`◆ ${row.title} · ${row.files.length} 个文件`, cyan)],
        body: [
          ...row.files.map((f) => rich(`${fileMark(f)} ${fileCode(f)} ${filePath(f)}  ${lineStats(f)}`)),
          rich(''),
          rich(row.files.every(fullyStaged) ? 's 取消暂存整组' : 's 暂存整组', dim),
          ...(row.module ? [rich('Enter 跳到地图上的模块    r 对模块提要求', dim)] : []),
        ],
      };
    const f = row.file;
    const staged = p?.staged ?? !hasWorkingChange(f);
    const both = f.staged && hasWorkingChange(f);
    const body: Rich[] = [];
    const modules = modulesText(s, f.modules);
    if (modules) body.push(...fromLines(wrap(`模块：${modules}`, width, dim)));
    if (!p?.data) body.push(rich(p?.error ?? '正在读取差异…', p?.error ? gold : dim));
    else {
      body.push({ segs: [seg(`+${p.data.stats.additions}`, green), seg(`  −${p.data.stats.deletions}`, red)] });
      for (const r of diffRows(p.key, p.data.diff, width, [f.path, ...(f.orig_path ? [f.orig_path] : [])])) body.push(r);
      if (p.data.truncated) body.push(rich('差异已截短', gold));
    }
    return {
      title: staged ? '已暂存改动' : '未暂存改动',
      head: [
        {
          segs: [
            seg(`${fileCode(f)} ${filePath(f)}`, fileHead),
            seg(` · ${staged ? '已暂存的改动' : f.untracked ? '新文件' : '未暂存的改动'}${both ? '  t 切换' : ''}`, cyan),
          ],
        },
      ],
      body,
    };
  }
  if (g.tab === 'branches') {
    const b = g.branches;
    if (!b) return { title: '分支与工作树', body: [rich(g.errors.branches ?? '正在读取分支…', dim)] };
    if (!b.is_git) return { title: '分支与工作树', body: notGit() };
    const branch = b.branches[g.index.branches];
    const body: Rich[] = [];
    if (branch) {
      if (branch.upstream) body.push(rich(`上游 ${branch.upstream}`, dim));
      const track = [branch.ahead ? `领先 ${branch.ahead}` : '', branch.behind ? `落后 ${branch.behind}` : ''].filter(Boolean).join(' · ');
      if (track) body.push(rich(track, gold));
      body.push(...wrapRich([{ segs: [seg(branch.head.slice(0, 7), hashTone), seg(` ${branch.subject}`)] }], width));
      body.push(rich(branch.current ? '当前分支' : 'Enter 切换到此分支', branch.current ? green : dim));
    }
    body.push(rich(''), rich(`工作树 (${b.worktrees.length})`, cyan));
    for (const w of b.worktrees) {
      const name = w.branch ?? (w.head ? `分离 ${w.head.slice(0, 7)}` : 'bare 仓库 · 无 HEAD');
      body.push(rich(`${w.current ? '* ' : '  '}${name}`, w.current ? green : undefined));
      body.push(...fromLines(wrap(`  ${w.path}`, width, dim)));
    }
    return {
      title: '分支与工作树',
      head: [branch ? { segs: [seg(branch.current ? '* ' : '  ', green), seg(branch.name, branch.current ? green : cyan)] } : rich('分支', cyan)],
      body,
    };
  }
  const log = g.log;
  if (!log) return { title: '提交详情', body: [rich(g.errors.log ?? '正在读取提交历史…', dim)] };
  if (!log.is_git) return { title: '仓库状态', body: notGit() };
  const c = log.commits[g.index.log];
  if (!c) return { title: '提交详情', body: [rich('还没有提交', dim)] };
  const body: Rich[] = [...fromLines(wrap(`${c.author} · ${c.relative_time}`, width, dim))];
  const modules = modulesText(s, c.modules);
  if (modules) body.push(...fromLines(wrap(`模块：${modules}`, width, gold)));
  const files = p?.data?.files_changed;
  if (files?.length)
    for (const f of files)
      body.push(...wrapRich([{ segs: [seg(`${f.status} `, gold), seg(f.path), seg(`  +${f.additions}`, green), seg(` -${f.deletions}`, red)] }], width));
  else for (const path of c.files) body.push(...fromLines(wrap(path, width)));
  body.push(rich(''));
  if (!p?.data) body.push(rich(p?.error ?? '正在读取差异…', p?.error ? gold : dim));
  else {
    for (const r of diffRows(p.key, p.data.diff, width, (p.data.files_changed ?? []).map((x) => x.path))) body.push(r);
    if (p.data.truncated) body.push(rich('差异已截短', gold));
  }
  return { title: '提交详情', head: [{ segs: [seg(c.short_hash, hashTone), seg(` ${c.subject}`, cyan)] }], body };
}

// ---- rounded boxes ----
/** `╭─title─…─╮`, exactly `w` cells. The title is clipped before the corners ever are. */
function boxTop(title: Seg[], w: number, tone: string, color: boolean) {
  if (w < 2) return paint('─'.repeat(Math.max(0, w)), tone, color);
  const room = w - 3;
  const shown = room >= 1 ? fitSegs(title, room) : [];
  const used = segsWidth(shown);
  const rule = Math.max(0, w - 3 - used);
  return (
    paint(room >= 1 ? '╭─' : '╭', tone, color) +
    shown.map((s) => paint(s.text, s.tone, color)).join('') +
    paint('─'.repeat(room >= 1 ? rule : w - 2) + '╮', tone, color)
  );
}
/** `╰──…─1 of N─╯`. */
function boxBottom(counter: string, w: number, tone: string, color: boolean, counterTone?: string) {
  if (w < 2) return paint('─'.repeat(Math.max(0, w)), tone, color);
  const text = counter && displayWidth(counter) <= w - 4 ? counter : '';
  const rule = w - 2 - displayWidth(text) - (text ? 1 : 0);
  return paint('╰' + '─'.repeat(rule), tone, color) + (text ? paint(text, counterTone ?? tone, color) + paint('─', tone, color) : '') + paint('╯', tone, color);
}
const boxRow = (inner: string, tone: string, color: boolean, w = 2) =>
  w < 2 ? paint('│'.repeat(Math.max(0, w)), tone, color) : paint('│', tone, color) + inner + paint('│', tone, color);

interface Box {
  tab?: GitTab;
  title: Seg[];
  x: number;
  y: number;
  w: number;
  h: number;
  focus: boolean;
}

// The top bar owns 1–4. Panels name the keys that really reach them (b, l); files are
// reached with Tab, so that title carries no key.
const panelTitles: Record<GitTab, string> = { changes: '文件 · 变更', branches: '本地分支', log: '提交历史' };
const panelKeys: Record<GitTab, string> = { changes: '', branches: 'b', log: 'l' };
/** ` (过期)` when the list on screen may no longer match the repository. */
const staleMark = (s: State, tab: GitTab) =>
  (tab === 'changes' ? s.gitStale : s.git.stale[tab]) ? [seg(' (过期)', gold)] : [];

/** Draws one left list panel into `out` (rows `y..y+h-1`) and records its hit areas. */
function drawPanel(s: State, out: string[][], box: Box, color: boolean) {
  const g = s.git;
  const tab = box.tab!;
  const tone = box.focus ? focusBorder : restBorder;
  const inner = Math.max(0, box.w - 2);
  const view = Math.max(0, box.h - 2);
  const { items, message } = listing(s, tab);
  const sel = g.index[tab];
  const at = items.findIndex((it) => it.index === sel);
  let scroll = g.listScroll[tab];
  // Follow the selection when it moved or the panel resized; otherwise keep a wheel scroll.
  const last = g.drawn[tab];
  if (at >= 0 && (!last || last.sel !== sel || last.view !== view))
    scroll = at < scroll ? at : at >= scroll + view ? at - view + 1 : scroll;
  g.listScroll[tab] = clamp(scroll, Math.max(0, items.length - view));
  g.drawn[tab] = { sel, view };
  const counter = items.length ? `${(at >= 0 ? at : 0) + 1} of ${items.length}` : '';
  g.panels.push({ x: box.x, y: box.y, width: box.w, height: box.h, tab });
  const rows: string[] = [boxTop(box.title, box.w, tone, color)];
  for (let i = 0; i < view; i++) {
    const y = box.y + 1 + i;
    if (message) {
      const m = message[i];
      rows.push(boxRow(m ? paintSegs(m.segs, inner, color, m.fill) : ' '.repeat(inner), tone, color, box.w));
      continue;
    }
    const item = items[g.listScroll[tab] + i];
    if (!item) {
      rows.push(boxRow(' '.repeat(inner), tone, color, box.w));
      continue;
    }
    const { segs, check } = item.format(inner);
    g.rows.push({
      x: box.x + 1,
      y,
      width: inner,
      height: 1,
      index: item.index,
      tab,
      key: item.key,
      epoch: g.epoch,
      ...(check && { check: { x: box.x + 1, y, width: 3, height: 1 } }),
    });
    // The focused panel's selection is a bright bar; other panels mark theirs in reverse.
    const barTone = box.focus ? bar : '7';
    const body =
      item.index === sel ? paintSegs([{ text: segsText(fitSegs(segs, inner)), tone: barTone }], inner, color, barTone) : paintSegs(segs, inner, color);
    rows.push(boxRow(body, tone, color, box.w));
  }
  rows.push(boxBottom(counter, box.w, tone, color, box.focus ? focusTitle : undefined));
  rows.forEach((r, i) => (out[box.y - top + i] ??= []).push(r));
}

function drawStatus(s: State, out: string[][], box: Box, color: boolean) {
  s.git.statusBox = { x: box.x, y: box.y, width: box.w, height: box.h };
  const tone = restBorder;
  const inner = Math.max(0, box.w - 2);
  const rows = [boxTop(box.title, box.w, tone, color)];
  for (let i = 0; i < box.h - 2; i++) rows.push(boxRow(i ? ' '.repeat(inner) : paintSegs(statusLine(s), inner, color), tone, color, box.w));
  rows.push(boxBottom('', box.w, tone, color));
  rows.forEach((r, i) => (out[box.y - top + i] ??= []).push(r));
}

function drawPane(s: State, out: string[][], box: Box, color: boolean) {
  const g = s.git;
  const tone = box.focus ? focusBorder : restBorder;
  const inner = Math.max(0, box.w - 2);
  // No room inside the frame: never build (or wrap) the preview body at all.
  const p: Pane = inner > 0 ? pane(s, inner) : { title: '', body: [] };
  if (inner <= 0) g.diffScroll = 0;
  const head = p.head ?? [];
  const view = Math.max(0, box.h - 2 - head.length);
  const body = p.body;
  g.diffMax = Math.max(0, body.length - view);
  g.diffScroll = clamp(g.diffScroll, g.diffMax);
  const counter = g.diffMax ? `${g.diffScroll + 1}/${g.diffMax + 1}` : '';
  // The preview is read-only: a plain title and how to scroll it, no key that focuses it.
  const title: Seg[] = [seg(p.title, cyan), ...(g.diffMax ? [seg(' · J/K 滚动', dim)] : [])];
  const rows = [boxTop(title, box.w, tone, color)];
  for (const h of head.slice(0, Math.max(0, box.h - 2))) rows.push(boxRow(paintSegs(h.segs, inner, color, h.fill), tone, color, box.w));
  for (let i = 0; i < view; i++) {
    const r = body[g.diffScroll + i];
    rows.push(boxRow(r ? paintSegs(r.segs, inner, color, r.fill) : ' '.repeat(inner), tone, color, box.w));
  }
  rows.push(boxBottom(counter, box.w, tone, color));
  g.pane = { x: box.x, y: box.y, width: box.w, height: box.h };
  rows.forEach((r, i) => (out[box.y - top + i] ??= []).push(r));
}

/**
 * Heights of the left column. Tall (>= 20): a 3-row status box, then each unfocused list gets
 * what it shows (at most about a fifth of the rest, never under 3 rows) and the focused list
 * takes everything left. Short: no status box; the focused list gets the most, the other two
 * keep 3 rows each (top, their current row, bottom with the counter) so they stay clickable.
 */
function leftHeights(height: number, focus: GitTab, sizes: Record<GitTab, number>) {
  const tall = height >= 20;
  const status = tall ? 3 : 0;
  const rest = height - status;
  const h: Record<GitTab, number> = { changes: 3, branches: 3, log: 3 };
  if (tall) {
    const cap = Math.max(3, Math.floor(rest * 0.22));
    for (const t of gitTabs) if (t !== focus) h[t] = Math.max(3, Math.min(cap, sizes[t] + 2));
    h[focus] = rest - gitTabs.filter((t) => t !== focus).reduce((n, t) => n + h[t], 0);
  } else h[focus] = rest - 3 * (gitTabs.length - 1);
  return { status, h };
}

export function gitBody(s: State, width: number, height: number, color: boolean): string[] {
  const g = s.git;
  g.rows = [];
  g.panels = [];
  g.pane = undefined;
  g.statusBox = undefined;
  if (height <= 0 || width <= 0) {
    g.diffMax = 0;
    return Array.from({ length: Math.max(0, height) }, () => '');
  }
  const out: string[][] = [];
  const title = (tab: GitTab, focus: boolean): Seg[] => [
    ...(panelKeys[tab] ? [seg(`[${panelKeys[tab]}]`, focus ? focusTitle : dim), seg('─', focus ? focusBorder : restBorder)] : []),
    seg(panelTitles[tab], focus ? focusTitle : undefined),
    ...staleMark(s, tab),
  ];
  if (width >= 76 && height >= 11) {
    const lw = Math.max(30, Math.min(54, Math.round(width * 0.38)));
    const sizes = { changes: Math.max(2, s.gitChanges.length), branches: Math.max(1, g.branches?.branches.length ?? 1), log: Math.max(1, g.log?.commits.length ?? 1) };
    const { status, h } = leftHeights(height, g.tab, sizes);
    let y = top;
    if (status) {
      drawStatus(s, out, { title: [seg('状态')], x: 0, y, w: lw, h: status, focus: false }, color);
      y += status;
    }
    for (const tab of gitTabs) {
      drawPanel(s, out, { tab, title: title(tab, tab === g.tab), x: 0, y, w: lw, h: h[tab], focus: tab === g.tab }, color);
      y += h[tab];
    }
    drawPane(s, out, { title: [], x: lw, y: top, w: width - lw, h: height, focus: false }, color);
    return Array.from({ length: height }, (_, i) => (out[i] ?? []).join(''));
  }
  // Single column: the focused panel on top, the preview below.
  const listH = height >= 9 ? Math.max(3, Math.floor(height * 0.45)) : height;
  drawPanel(s, out, { tab: g.tab, title: title(g.tab, true), x: 0, y: top, w: width, h: Math.min(listH, height), focus: true }, color);
  if (height - listH >= 3) drawPane(s, out, { title: [], x: 0, y: top + listH, w: width, h: height - listH, focus: false }, color);
  else g.diffMax = 0;
  return Array.from({ length: height }, (_, i) => (out[i] ?? []).join(''));
}

// ---- footer ----
/** Hints by priority; the lowest drop first, but `? 帮助  q 退出` always stays. */
function pick(hints: string[], width: number) {
  const tail = ['? 帮助', 'q 退出'];
  const out: string[] = [];
  for (const h of hints) if (displayWidth([...out, h, ...tail].join('  ')) <= width) out.push(h);
  return [...out, ...tail].join('  ');
}
export function gitHints(s: State, width: number): { summary: string; hints: string } {
  const p = s.panel;
  if (p?.kind === 'tree')
    return {
      summary: '',
      hints: p.filtering
        ? 'Enter 完成  Esc 清除  Tab 切换视角'
        : 'Enter 源码  g 差异  s 暂存  m 跳到模块  Tab 切换视角  / 过滤  Esc 关闭',
    };
  if (p?.kind === 'commit') return { summary: '', hints: 'Enter 提交  Esc 取消' };
  if (p?.kind === 'confirm') return { summary: '', hints: 'y 确认  Esc 取消' };
  const g = s.git;
  if (g.tab === 'branches') {
    const b = g.branches?.branches[g.index.branches];
    return {
      summary: b ? `${b.name} · ${b.subject}` : '',
      hints: pick([b && !b.current ? 'Enter 切换分支' : '', 'Tab 下一页', 'l 日志', 'f 文件树'].filter(Boolean), width),
    };
  }
  if (g.tab === 'log') {
    const c = g.log?.commits[g.index.log];
    return {
      summary: c ? `${c.short_hash} · ${c.author}` : '',
      hints: pick([c?.modules.length ? 'Enter 跳到模块' : '', 'b 分支', 'Tab 下一页', 'f 文件树'].filter(Boolean), width),
    };
  }
  const row = s.gitChanges[g.index.changes];
  if (!row) return { summary: '', hints: pick(['b 分支', 'l 日志', 'f 文件树'], width) };
  const files = row.kind === 'group' ? row.files : [row.file];
  const stage = files.every(fullyStaged) ? '取消暂存' : '暂存';
  const module = row.kind === 'group' ? row.module : row.module;
  const hints =
    row.kind === 'group'
      ? [`s ${stage}整组`, 'c 提交', 'S 全部', s.gitStale ? '' : 'P 推送', module ? 'Enter 跳到模块' : '', module ? 'r 提要求' : '', 'f 文件树']
      : [
          `s ${stage}`,
          'c 提交',
          // Out-of-date status: never offer the irreversible actions that depend on it.
          hasWorkingChange(row.file) && !s.gitStale ? 'u 丢弃' : '',
          s.gitStale ? '' : 'P 推送',
          module ? 'Enter 跳到模块' : 'Enter 源码',
          'v 源码',
          row.file.staged && hasWorkingChange(row.file) ? 't 切换差异' : '',
          module ? 'r 提要求' : '',
          'S 全部',
          'f 文件树',
        ];
  const summary =
    row.kind === 'group' ? `${row.title} · ${row.files.length} 个文件` : [row.file.path, modulesText(s, row.file.modules)].filter(Boolean).join(' · ');
  return { summary, hints: pick(hints.filter(Boolean), width) };
}

/** Clickable footer hints: each `KEY label` segment becomes a hit area sending KEY. */
export function hintRects(text: string, x0: number, y: number): (Rect & { key: Key })[] {
  const out: (Rect & { key: Key })[] = [];
  const names: Record<string, Key> = { Enter: 'enter', Esc: 'esc', Tab: 'tab' };
  let x = x0;
  for (const part of text.split(/( {2,})/)) {
    const size = displayWidth(part);
    if (part.trim() && !part.includes('…')) {
      const token = part.split(' ')[0];
      const key = names[token] ?? (token.length === 1 && token !== 'q' ? { text: token } : undefined);
      if (key) out.push({ x, y, width: size, height: 1, key });
    }
    x += size;
  }
  return out;
}

// ---- overlays: file tree, commit message, confirmations ----
/** `fixed`: the body is already exactly what fits; the modal must not page it. */
export function gitModal(
  s: State,
  width: number,
  height: number,
): { title: string; body: Line[]; fixed?: boolean } | undefined {
  const p = s.panel;
  if (p?.kind === 'commit') {
    // The message being typed and its cursor come first; staged files get what is left.
    // The body is exactly the visible rows, so it never scrolls the cursor out of view.
    const room = Math.max(1, height - 1);
    const st = s.git.status;
    const staged = st?.files.filter((f) => f.staged) ?? [];
    const hint = line('Enter 提交 · Esc 取消', dim);
    const input = wrap(`› ${p.text}▏`, width);
    // Label + hint around the input when there is room; the cursor line always stays.
    const frame = room >= 4 ? 2 : room >= 2 ? 1 : 0;
    const shownInput = input.slice(-Math.max(1, Math.min(input.length, room - frame)));
    const clipped = shownInput.length < input.length;
    const editor: Line[] = [
      ...(frame === 2 ? [line(clipped ? `提交说明 · 前面还有 ${input.length - shownInput.length} 行` : '提交说明', gold)] : []),
      ...shownInput,
      ...(frame ? [hint] : []),
    ];
    const left = room - editor.length;
    const summary: Line[] = [];
    if (left >= 1) {
      summary.push(line(`已暂存 ${staged.length} 个文件`, cyan));
      const fit = left - 1;
      const files = staged.length > fit ? staged.slice(0, Math.max(0, fit - 1)) : staged;
      for (const f of files) summary.push(line(`  ${fileCode(f)} ${filePath(f)}`, green));
      if (files.length < staged.length && summary.length < left)
        summary.push(line(`  另有 ${staged.length - files.length} 个文件`, dim));
    }
    return { title: '提交', body: [...summary, ...editor], fixed: true };
  }
  if (p?.kind === 'confirm') {
    if (p.action === 'discard')
      return {
        title: '确认丢弃',
        body: [
          ...wrap(`确认丢弃 ${p.path} 的改动？按 y 确认 / Esc 取消`, width, gold),
          ...wrap(
            p.untracked ? '这是未跟踪的新文件，丢弃后会从磁盘删除，无法恢复。' : '只丢弃未暂存的改动，已暂存的部分会保留。此操作无法撤销。',
            width,
            p.untracked ? red : dim,
          ),
        ],
      };
    const ahead = s.git.status?.ahead;
    return {
      title: '确认推送',
      body: [
        ...wrap(`确认推送分支 ${p.branch} 到远端？按 y 推送 / Esc 取消`, width, gold),
        ...(ahead ? [line(`本地领先远端 ${ahead} 个提交`, dim)] : []),
      ],
    };
  }
  if (p?.kind !== 'tree') return;
  const rows = s.treeList;
  const room = Math.max(0, height - 1);
  const body: Line[] = [];
  p.hits = [];
  const add = (l: Line, hit?: number | 'mode') => {
    if (body.length >= room) return;
    p.hits[body.length] = hit;
    body.push(l);
  };
  const module = p.mode === 'module';
  add(line(`${module ? '[按架构模块]  按目录' : ' 按架构模块  [按目录]'}    Tab 切换`, cyan), 'mode');
  add(
    p.filtering
      ? line(`/ ${p.filter}▏`, gold)
      : p.filter
        ? line(`过滤：${p.filter}    / 修改  Esc 清除`, gold)
        : line(`/ 过滤路径或模块名    共 ${new Set(rows.flatMap((r) => (r.kind === 'file' ? [r.file.path] : []))).size} 个文件`, dim),
  );
  if (p.fallback) add(line(p.error ? `${p.error} · 只显示地图关联的文件` : '当前服务未提供完整文件列表，只显示地图关联的文件', gold));
  else if (p.data?.truncated) add(line(`文件较多，只列出前 ${p.data.files.length} / ${p.data.total} 个`, gold));
  if (p.loading) add(line('正在读取文件列表…', dim));
  else if (!rows.length) add(line(p.filter ? '没有匹配的文件' : '还没有可显示的文件', dim));
  const view = Math.max(1, room - body.length);
  p.index = clamp(p.index, Math.max(0, rows.length - 1));
  p.scroll = clamp(p.index < p.scroll ? p.index : p.index >= p.scroll + view ? p.index - view + 1 : p.scroll, Math.max(0, rows.length - view));
  for (const [i, row] of rows.slice(p.scroll, p.scroll + view).entries()) {
    const index = p.scroll + i;
    const tone = index === p.index ? selected : undefined;
    if (row.kind === 'group') add(line(`${row.open ? '▾' : '▸'} ◆ ${row.title} (${row.count})`, tone ?? cyan), index);
    else if (row.kind === 'dir') add(line(`${'  '.repeat(row.depth)}${row.open ? '▾' : '▸'} ${row.name}/`, tone), index);
    else {
      const f = row.file;
      const mark = treeMark(f);
      const fileTone = tone ?? (mark === '?' ? red : f.unstaged ? gold : f.staged ? green : undefined);
      const left = `${'  '.repeat(row.depth)}${mark} ${row.name}`;
      add(line(module ? left : spread(left, modulesText(s, f.modules), width), fileTone), index);
    }
  }
  return { title: `文件树 · ${module ? '按架构模块' : '按目录'}`, body };
}

export { gitBadge };
