// V1.5 Git workbench and file tree: what the terminal draws. Layout is measured on plain
// text and painted last; every clickable area is recorded in screen coordinates.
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
  moduleTitle,
  treeMark,
  type Rect,
} from './git.js';
import type { ModuleRef } from './model.js';
import { clamp, cyan, dim, fit, gold, green, line, pad, paint, red, selected, spread, wrap, type Line } from './paint.js';
import type { State } from './state.js';
import { displayWidth } from './width.js';

const top = 2;
const modulesText = (s: State, modules: ModuleRef[] = []) =>
  [...new Set(modules.map((m) => moduleTitle(s.data.boards, m)))].join(' · ');

function diffLines(text: string, width: number): Line[] {
  return (text || '没有差异').split('\n').flatMap((t) =>
    wrap(t, width, t.startsWith('+') ? green : t.startsWith('-') ? red : t.startsWith('@@') ? cyan : undefined),
  );
}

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
  const stale = g.tab === 'changes' && st && s.gitStale ? '刷新失败，数据可能过期 · ' : '';
  const summary =
    g.tab === 'changes'
      ? st?.is_git
        ? `${stale}已暂存 ${st.staged_count} · 未暂存 ${st.unstaged_count} · 新文件 ${st.untracked_count}`
        : ''
      : g.tab === 'branches'
        ? g.branches?.is_git
          ? `${g.branches.branches.length} 个分支 · ${g.branches.worktrees.length} 个工作树`
          : ''
        : g.log?.is_git
          ? `最近 ${g.log.commits.length} 条提交`
          : '';
  const room = Math.max(0, width - x);
  return text + paint(spread('', summary, room), stale ? gold : dim, color);
}

// ---- body: list (left or top) + detail pane (right or bottom) ----
type Item = { text: string; tone?: string; index: number; check?: number };

function empty(s: State): string[] | undefined {
  const g = s.git;
  const notGit = ['当前项目不是 Git 仓库', '在项目目录运行 git init 后，这里会显示改动、分支和提交。'];
  if (g.tab === 'changes') {
    const st = g.status;
    if (!st) return [g.errors.changes ?? '正在读取 Git 状态…'];
    if (!st.is_git) return notGit;
    if (!st.files.length)
      return [
        '工作区干净，没有未提交的改动',
        `⎇ ${st.branch ?? '无分支'}${st.head ? `  ·  最新提交 ${st.head.slice(0, 7)}` : ''}`,
        '按 b 查看分支，按 l 查看提交历史',
      ];
  } else if (g.tab === 'branches') {
    const b = g.branches;
    if (!b) return [g.errors.branches ?? '正在读取分支…'];
    if (!b.is_git) return notGit;
    if (!b.branches.length) return ['还没有本地分支'];
  } else {
    const log = g.log;
    if (!log) return [g.errors.log ?? '正在读取提交历史…'];
    if (!log.is_git) return notGit;
    if (!log.commits.length) return ['还没有提交'];
  }
}

function items(s: State, width: number): Item[] {
  const g = s.git;
  if (g.tab === 'changes')
    return s.gitChanges.map((r, index) => {
      if (r.kind === 'group') return { text: `◆ ${r.title} (${r.files.length})`, tone: cyan, index };
      const f = r.file;
      return {
        text: spread(`  ${fileMark(f)} ${fileCode(f)} ${filePath(f)}`, lineStats(f), width),
        tone: f.untracked ? red : fullyStaged(f) ? green : gold,
        index,
        check: 2,
      };
    });
  if (g.tab === 'branches')
    return (g.branches?.branches ?? []).map((b, index) => {
      const track = [b.ahead ? `↑${b.ahead}` : '', b.behind ? `↓${b.behind}` : ''].filter(Boolean).join(' ');
      return {
        text: spread(`${b.current ? '*' : ' '} ${b.name}${track ? '  ' + track : ''}`, b.subject, width),
        tone: b.current ? green : undefined,
        index,
      };
    });
  return (g.log?.commits ?? []).map((c, index) => {
    const tags = c.modules.length ? ` [${modulesText(s, c.modules)}]` : '';
    return { text: spread(`${c.short_hash} ${c.subject}${tags}`, c.relative_time, width), index };
  });
}

/** Detail pane: a fixed title line plus a scrolling body. */
function pane(s: State, width: number): { title: Line; body: Line[] } {
  const g = s.git;
  const p = g.preview;
  if (g.tab === 'changes') {
    const row = s.gitChanges[g.index.changes];
    if (!row) return { title: line(''), body: [] };
    if (row.kind === 'group')
      return {
        title: line(`◆ ${row.title} · ${row.files.length} 个文件`, cyan),
        body: [
          ...row.files.map((f) => line(`${fileMark(f)} ${fileCode(f)} ${filePath(f)}  ${lineStats(f)}`)),
          line(''),
          line(
            row.files.every(fullyStaged) ? 's 取消暂存整组' : 's 暂存整组',
            dim,
          ),
          ...(row.module ? [line('Enter 跳到地图上的模块    r 对模块提要求', dim)] : []),
        ],
      };
    const f = row.file;
    const staged = p?.staged ?? !hasWorkingChange(f);
    const both = f.staged && hasWorkingChange(f);
    const body: Line[] = [];
    const modules = modulesText(s, f.modules);
    if (modules) body.push(...wrap(`模块：${modules}`, width, dim));
    if (!p?.data) body.push(line(p?.error ?? '正在读取差异…', p?.error ? gold : dim));
    else {
      body.push(line(`+${p.data.stats.additions}  −${p.data.stats.deletions}`, dim), ...diffLines(p.data.diff, width));
      if (p.data.truncated) body.push(line('差异已截短', gold));
    }
    return {
      title: line(
        `${fileCode(f)} ${filePath(f)} · ${staged ? '已暂存的改动' : f.untracked ? '新文件' : '未暂存的改动'}${both ? '  t 切换' : ''}`,
        cyan,
      ),
      body,
    };
  }
  if (g.tab === 'branches') {
    const b = g.branches;
    const branch = b?.branches[g.index.branches];
    const body: Line[] = [];
    if (branch) {
      if (branch.upstream) body.push(line(`上游 ${branch.upstream}`, dim));
      body.push(...wrap(`${branch.head.slice(0, 7)} ${branch.subject}`, width));
      body.push(line(branch.current ? '当前分支' : 'Enter 切换到此分支', branch.current ? green : dim));
    }
    body.push(line(''), line(`工作树 (${b?.worktrees.length ?? 0})`, cyan));
    for (const w of b?.worktrees ?? []) {
      const name = w.branch ?? (w.head ? `分离 ${w.head.slice(0, 7)}` : 'bare 仓库 · 无 HEAD');
      body.push(line(`${w.current ? '* ' : '  '}${name}`, w.current ? green : undefined));
      body.push(...wrap(`  ${w.path}`, width, dim));
    }
    return { title: line(branch ? `${branch.current ? '* ' : ''}${branch.name}` : '分支', cyan), body };
  }
  const c = s.git.log?.commits[g.index.log];
  if (!c) return { title: line(''), body: [] };
  const body: Line[] = [...wrap(`${c.author} · ${c.relative_time}`, width, dim)];
  const modules = modulesText(s, c.modules);
  if (modules) body.push(...wrap(`模块：${modules}`, width, gold));
  const files = p?.data?.files_changed;
  if (files?.length)
    for (const f of files) body.push(...wrap(`${f.status} ${f.path}  +${f.additions} -${f.deletions}`, width));
  else for (const path of c.files) body.push(...wrap(path, width));
  body.push(line(''));
  if (!p?.data) body.push(line(p?.error ?? '正在读取差异…', p?.error ? gold : dim));
  else {
    body.push(...diffLines(p.data.diff, width));
    if (p.data.truncated) body.push(line('差异已截短', gold));
  }
  return { title: line(`${c.short_hash} ${c.subject}`, cyan), body };
}

export function gitBody(s: State, width: number, height: number, color: boolean): string[] {
  const g = s.git;
  g.rows = [];
  g.pane = undefined;
  if (height <= 0) return [];
  const message = empty(s);
  if (message) return Array.from({ length: height }, (_, i) => paint(pad(message[i - 1] ?? '', width), i === 1 ? cyan : dim, color));
  const wide = width >= 84;
  const stacked = !wide && height >= 9;
  const lw = wide ? Math.min(width - 24, clamp(Math.round(width * 0.42), 60) || 34) : width;
  const listWidth = wide ? Math.max(34, lw) : width;
  const lh = stacked ? Math.max(3, Math.floor((height - 1) * 0.45)) : height;
  const pw = wide ? width - listWidth - 1 : width;
  const ph = wide ? height : stacked ? height - lh - 1 : 0;
  const list = items(s, listWidth);
  const sel = g.index[g.tab];
  const scroll = sel < g.listScroll ? sel : sel >= g.listScroll + lh ? sel - lh + 1 : g.listScroll;
  g.listScroll = clamp(scroll, Math.max(0, list.length - lh));
  const left: string[] = [];
  for (let i = 0; i < lh; i++) {
    const item = list[g.listScroll + i];
    const y = top + i;
    if (!item) {
      left.push(pad('', listWidth));
      continue;
    }
    g.rows.push({
      x: 0,
      y,
      width: listWidth,
      height: 1,
      index: item.index,
      ...(item.check !== undefined && { check: { x: item.check, y, width: 3, height: 1 } }),
    });
    left.push(paint(pad(item.text, listWidth), item.index === sel ? selected : item.tone, color));
  }
  const right: string[] = [];
  if (ph) {
    const { title, body } = pane(s, pw);
    const room = Math.max(0, ph - 1);
    g.diffMax = Math.max(0, body.length - room);
    g.diffScroll = clamp(g.diffScroll, g.diffMax);
    const counter = g.diffMax ? `  ${g.diffScroll + 1}/${g.diffMax + 1}` : '';
    right.push(paint(pad(fit(title.text, Math.max(1, pw - displayWidth(counter))) + counter, pw), title.tone, color));
    for (let i = 0; i < room; i++) {
      const item = body[g.diffScroll + i];
      right.push(paint(pad(item?.text ?? '', pw), item?.tone, color));
    }
    g.pane = { x: wide ? listWidth + 1 : 0, y: top + (wide ? 0 : lh + 1), width: pw, height: ph };
  } else g.diffMax = 0;
  if (wide) return left.map((l, i) => l + paint('│', dim, color) + right[i]);
  const out = [...left];
  if (ph) out.push(paint(pad('─ 详情 ', width, '─'), dim, color), ...right);
  return out;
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
