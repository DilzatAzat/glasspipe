import { badges, drift, driftLabels, driftSummary, driftText, labels, marks, nodeKey, status, syncPrompt, track, views } from './model.js';
import { gitTabLabels, gitTabs } from './git.js';
import type { State } from './state.js';
import { displayWidth, stripAnsi } from './width.js';
import { clamp, cyan, dim, fit, gold, green, line, paint, pad, red, selected, wrap, type Line } from './paint.js';
import { gitBadge, gitBody, gitContext, gitHints, gitModal, hintRects } from './gitView.js';

// The canvas may style cells with SGR, but never let other terminal commands
// (including a stray newline in a label) cross the output boundary.
function canvasLine(value: string, width: number, color: boolean) {
  const plain = color ? value.replace(/\x1b\[[0-9;:]*m/g, '') : value;
  if (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(plain)) return fit(value, width);
  return value;
}

function detail(s: State, width: number): Line[] {
  const { row, data } = s;
  if (!row)
    return [
      line('项目概况', cyan),
      ...wrap(data.project_name, width),
      line(`地图 ${Object.keys(data.boards).length} · 运行 ${data.runs.length}`),
    ];
  const { run, node, board } = row;
  if (node && board) {
    const result = [...wrap(node.title, width, cyan)];
    const add = (value?: string, tone?: string) => {
      if (value) result.push(...wrap(value, width, tone));
    };
    // Drift goes first: the rest of the card may describe code that is no longer there.
    const d = drift(data, board, node);
    if (d) {
      const reason = data.node_freshness[nodeKey(board, node)]?.reason;
      add(`${d === 'missing' ? '!' : '△'} ${driftLabels[d]}${reason ? ' · ' + reason : ''}`, d === 'missing' ? red : gold);
      add(`同步：在 AI 对话里说「${syncPrompt}」`, dim);
    }
    add(badges(data, board, node, false), gold);
    const task = s.review ?? marks(data, board, node)[0];
    if (task) {
      add(`${task.id} · ${task.state === 'review' ? '待确认' : '待办'}  ${task.instruction}`, gold);
      add(task.result_summary);
      if (s.review)
        add(data.is_demo ? 'g 审改动   n 下一条' : 'g 审改动   a 确认通过   x 还要再改   n 下一条', green);
    }
    add(node.spec?.responsibility || node.detail?.summary);
    add(node.current_task);
    add(node.trigger && `触发 · ${node.trigger}`);
    add(node.outcome && `结果 · ${node.outcome}`);
    for (const link of row.links ?? []) add(link, dim);
    if (node.trace?.length) {
      add('黑盒透视', cyan);
      node.trace.forEach((t, i) => {
        add(`${i + 1}  ${t.stage} › ${t.title}`);
        add(t.detail, dim);
      });
    }
    for (const e of node.error_cases ?? []) add(`! ${e.condition} · ${e.message}`, gold);
    for (const a of node.anchors ?? []) add(`v  ${a.path}`, dim);
    return result;
  }
  if (run) {
    const result = [...wrap(run.macro_summary || run.title, width, cyan), ...wrap(track(run), width)];
    const phase = run.phases?.[s.selectedPhaseIndex];
    if (phase) result.push(...wrap(`${phase.title} · ${phase.detail || phase.summary}`, width, gold));
    if (s.spansExpanded) {
      result.push(line('原始步骤 · e 收起', cyan));
      for (const span of run.spans ?? []) {
        result.push(...wrap(`${status(span.status)} ${span.tool_name} · ${span.title}`, width, cyan));
        for (const v of [span.input_summary, span.output_summary]) if (v) result.push(...wrap(v, width));
      }
    }
    for (const p of run.phases ?? []) {
      if (p === phase) continue;
      result.push(...wrap(`${status(p.status)} ${p.title}`, width, cyan), ...wrap(p.summary, width));
    }
    result.push(line('涉及模块', cyan));
    for (const m of run.touched_modules ?? []) result.push(...wrap(`${m.title} · ${m.span_count} 步`, width));
    return result;
  }
  return [line('暂无详情')];
}

const help = [
  '1 工作白盒   2 用户全流程   3 系统架构   4 Git',
  'Tab 切换视图    ←↑↓→ / hjkl 选卡片',
  'HJKL 平移画布    空格 / z 折叠或展开分支',
  'Enter 下钻、跳转模块或查看详情',
  'Esc 关闭浮层或返回上级    Shift + 滚轮横移',
  '单击选中，再点进入；点击浮层外关闭',
  '按住 Shift / Option 拖动可选择文字',
  'd 详情与黑盒透视    e 展开或收起原始步骤',
  'v 源码    g git diff    [ / ] 切换文件',
  'j/k 滚动面板    PgUp/PgDn 翻页',
  'r 提要求    Tab 切换提示范围    Enter 提交',
  'n 切换待确认项    a 确认通过    x 还要再改',
  '/ 全局搜索    Enter 查找或跳转    退格编辑',
  'f 文件树：Tab 按模块 / 按目录    / 过滤    m 跳到模块',
  '4 Git：左侧 文件 · 变更 / [b] 本地分支 / [l] 提交历史 同屏',
  'Git 里 Tab 只在这三个列表间循环；1–4 仍切换顶栏视图',
  '单击列表、标题或行即聚焦并选中；j / k 选行；状态和右侧预览只读',
  's / 空格 暂存或取消（分组头 = 整个模块）    S 全部',
  'c 提交    u 丢弃改动    P 推送（都会先确认）',
  'Enter 跳到模块或切换分支    t 切换已暂存 / 未暂存差异',
  'J / K、PgUp / PgDn 滚动右侧差异    底栏提示可点击',
  '滚轮：列表上滚动该列表，右侧滚动差异；状态框不响应',
  'R 重新扫描    ? 帮助    q / Ctrl-C 退出',
];
function modalLines(s: State, width: number, height: number) {
  const p = s.panel;
  let title = '详情',
    body: Line[] = [];
  const workbench = gitModal(s, width, height);
  if (workbench) {
    title = workbench.title;
    body = workbench.body;
    // The tree keeps its own selection in view and the commit box its cursor: never paged.
    if (p?.kind === 'tree' || workbench.fixed) {
      s.maxScroll = s.scroll = 0;
      return [line(title, cyan), ...body.slice(0, Math.max(1, height - 1))];
    }
  } else if (p?.kind === 'help') {
    title = '快捷键';
    body = help.flatMap((h) => wrap(h, width));
  } else if (p?.kind === 'compose' || p?.kind === 'search') {
    title = p.kind === 'compose' ? '提要求' : '全局搜索';
    const input = wrap(`› ${p.text}▏`, width);
    if (p.kind === 'compose') {
      const n = p.target.node;
      body.push(line(n.title, cyan), line('Tab 切换范围 · Enter 提交 · Esc 取消', dim));
      const selectedCase = n.error_cases?.[p.scope - 1];
      body.push(...wrap(`范围：${s.scopeLabel}`, width, gold));
      if (selectedCase) body.push(...wrap(selectedCase.message, width).slice(0, 3));
    } else if (p.hits) {
      const count = Math.max(1, height - 3);
      const start = clamp(p.index - Math.floor(count / 2), p.hits.length - count);
      return [
        line(`全局搜索 · ${p.hits.length} 条   退格编辑`, cyan),
        line(p.text),
        ...p.hits
          .slice(start, start + count)
          .map((hit, i) =>
            line(
              `${hit.node_title || hit.anchor?.path || ''}  ${hit.snippet}`,
              start + i === p.index ? selected : undefined,
            ),
          ),
      ];
    } else body.push(line(p.loading ? '正在查找…' : '输入关键字，按 Enter 查找', dim));
    body.push(...input.slice(-Math.max(1, height - body.length - 1)));
  } else if (p?.kind === 'file' || p?.kind === 'diff') {
    title = `${p.kind === 'file' ? '源码' : 'git diff'}  ${p.index + 1}/${p.sources.length}  ${p.sources[p.index].path}`;
    if (!p.data) body.push(line(s.notice || '正在读取…', dim));
    else if (p.kind === 'file') {
      const f = p.data;
      if (f.kind === 'directory') body.push(...(f.entries ?? []).map((e) => line(e.path)));
      else
        f.content.split('\n').forEach((value, i) => {
          const n = f.start_line + i,
            focus = f.focus_line === n;
          // Count wrapped display rows before the focus, not source line numbers.
          if (focus && p.focusWidth !== width) {
            s.scroll = Math.max(0, body.length - Math.min(4, Math.floor(height / 2)));
            p.focusWidth = width;
          }
          const prefix = `${focus ? '>' : ' '} ${String(n).padStart(4)} │ `;
          const indent = displayWidth(prefix);
          const pieces = wrap(value, Math.max(1, width - indent));
          for (const [j, piece] of pieces.entries())
            body.push(line((j ? ' '.repeat(indent) : prefix) + piece.text, focus ? cyan : undefined));
        });
      if (f.truncated) body.push(line('已显示部分内容', dim));
    } else {
      if (p.review) body.push(line(`${p.review.id} · ${p.review.instruction}`, gold));
      body.push(line(`+${p.data.stats.additions}  −${p.data.stats.deletions}    [ ] 切换文件`, dim));
      for (const text of (p.data.diff || '没有差异').split('\n')) {
        const tone = text.startsWith('+')
          ? green
          : text.startsWith('-')
            ? red
            : text.startsWith('@@')
              ? cyan
              : undefined;
        body.push(...wrap(text, width, tone));
      }
      if (p.data.truncated) body.push(line('差异已截短', gold));
    }
  } else body = detail(s, width);
  const room = Math.max(1, height - 1);
  s.maxScroll = Math.max(0, body.length - room);
  const start = clamp(s.scroll, s.maxScroll);
  s.scroll = start;
  const counter = s.maxScroll ? `${start + 1}/${s.maxScroll + 1}  ` : '';
  return [line(counter + title, cyan), ...body.slice(start, start + room)];
}


function header(s: State, width: number, color: boolean) {
  const statusText = s.data.is_demo ? '示例只读' : !color ? '快照' : s.connected ? '● 实时' : '○ 重连中';
  const short: Record<string, string> = { work: '工作', journey: '流程', arch: '架构' };
  // A failed refresh keeps the last status visible but says it may be out of date.
  const badge = gitBadge(s.git.status) + (s.git.status?.is_git && s.gitStale ? ' (过期)' : '');
  // Tabs always read [1] [2] [3] [4] from left to right, flush right. When room runs out the
  // Git badge goes first (Git ⎇ … → Git → bare [4]), then the map tabs shorten.
  const mark = (view: string) => (view === s.view ? '▸' : ' ');
  const mapTabs = (level: number) =>
    views.map((view, i) => {
      const name = level === 0 || (level === 1 && view === s.view) ? labels[view] : level <= 2 ? short[view] : '';
      return `${mark(view)}[${i + 1}${name ? ' ' + name : ''}]`;
    });
  const gitTabs = [`Git${badge ? ' ' + badge : ''}`, 'Git', ''].map((label) => `${mark('git')}[4${label ? ' ' + label : ''}]`);
  const brandFor = (space: number) => (space >= 18 ? 'Glasspipe │ ' : space >= 10 ? 'GP │ ' : '');
  // Prefer the longest tabs that leave a little room for the project and status on the left.
  const want = displayWidth(statusText) + 1;
  // Steps from widest to narrowest: full names with each Git form, then shorter map names
  // with the bare [4]. Each step is narrower than the one before, so nothing comes back.
  const steps = [
    ...gitTabs.map((git) => ({ maps: mapTabs(0), git })),
    ...[1, 2, 3].map((level) => ({ maps: mapTabs(level), git: gitTabs[2] })),
  ];
  const chosen =
    steps.find(({ maps, git }) => {
      const used = displayWidth([...maps, git].join(''));
      // The badge needs 8 extra cells of slack, the plain tabs only the status text.
      return used + (git === gitTabs[0] && badge ? want + 8 : want) <= width;
    }) ?? steps.at(-1)!;
  const tabs = [...chosen.maps, chosen.git];
  const tabViews = [...views, 'git' as const];
  const tabsWidth = displayWidth(tabs.join(''));
  const space = Math.max(0, width - tabsWidth);
  // The connection state is reserved first and never cut; brand and project share what is left.
  const status = displayWidth(statusText) < space ? statusText : '';
  // Room left of the status, keeping one space before it.
  const left = space - (status ? displayWidth(status) + 1 : 0);
  // The brand needs its own width plus a few cells for the project name.
  const brand = brandFor(left);
  const room = left - displayWidth(brand);
  const prefix = pad(brand + (room > 1 ? fit(s.data.project_name, room - 1) + ' ' : '') + status, space);
  let text = paint(prefix, cyan, color);
  s.tabs = [];
  let x = space;
  for (const [i, tab] of tabs.entries()) {
    const visible = fit(tab, width - x);
    const size = displayWidth(visible);
    if (!size) break;
    const view = tabViews[i];
    s.tabs.push({ x, y: 0, width: size, height: 1, view });
    const tone = view === s.view ? selected : view === 'git' && badge ? gold : dim;
    text += paint(visible, tone, color);
    x += size;
  }
  return text;
}

/**
 * Live drift for the context strip, longest form that fits: `⚠ 1 源码缺失 · 2 源码已变`, then
 * `⚠ 缺1 变2`, then `⚠3`. `reserve(i)` is the room candidate i must leave to the left side.
 */
function driftWarn(s: State, room: number, reserve: (i: number) => number) {
  const d = driftSummary(s.data);
  const full = driftText(d);
  if (!full) return { text: '', tone: undefined as string | undefined };
  const short = `⚠${d.missing ? ` 缺${d.missing}` : ''}${d.stale ? ` 变${d.stale}` : ''}`;
  const tiny = `⚠${d.missing + d.stale}`;
  const text = [full, short, tiny].find((t, i) => displayWidth(t) + 1 + reserve(i) <= room) ?? '';
  return { text: text && ' ' + text, tone: d.missing ? red : gold };
}

function context(s: State, width: number, arrows: string, color: boolean) {
  s.backButton = undefined;
  if (s.view === 'git') {
    // Git keeps its sub-tabs (actions) first; the drift summary takes the room after them
    // and the per-tab counts give way.
    const tabs = displayWidth(gitTabs.map((t) => `[${gitTabLabels[t]}]`).join(' '));
    // Only the tiny `⚠N` may take room from the last sub-tab (still reachable with Tab).
    const warn = driftWarn(s, width, (i) => (i < 2 ? tabs : 0));
    const strip = gitContext(s, width - displayWidth(warn.text), color);
    return strip + paint(warn.text, warn.tone, color);
  }
  let text: string;
  if (s.stack.length > 1) {
    s.backButton = { x: 0, y: 1, width: 2, height: 1 };
    text = '← ' + s.stack.map((loc) => s.data.boards[loc.board].title).join(' › ');
  } else if (s.view === 'work') {
    const run = s.row?.run;
    // The canvas already draws the phase track; this bar carries the run's identity.
    text = run
      ? `${run.harness}  ·  ${run.title}  ·  ${run.phases?.length ?? 0} 阶段  ·  涉及模块 ${run.touched_modules?.length ?? 0}  ·  e ${s.spansExpanded ? '收起' : '展开'}明细`
      : '工作白盒';
  } else {
    const layers = s.rows.flatMap((row) => (row.group ? [row.group] : []));
    text = `${s.board?.title || labels[s.view]}  ·  ${s.rows.length} ${s.view === 'arch' ? '模块' : '步骤'}`;
    // Without any explicit layer every module falls into the default group: nothing to list.
    const layered = s.board?.nodes.some((n) => n.layer?.trim());
    if (layered && layers.length && !(layers.length === 1 && layers[0] === '模块'))
      text += '  ·  ' + layers.join(' → ');
  }
  // In an 18-row strip a dim arrow is easy to miss: label the overflow and highlight it.
  const right = fit(arrows && width >= 72 ? `[滚动 ${arrows}]` : arrows, width);
  // Live drift sits just left of the scroll hint. It comes before the descriptive text: the
  // text is cut first, then the summary turns compact. The back button (`← `) always stays.
  const room = width - displayWidth(right);
  const gap = right ? 2 : 0;
  const textW = displayWidth(text);
  const keep = s.backButton ? 2 : 0;
  const warn = driftWarn(s, room - gap, (i) => Math.max(keep, Math.min([12, 4, 0][i], textW)));
  const warnText = warn.text && warn.text + ' '.repeat(gap);
  return (
    paint(pad(text, room - displayWidth(warnText)), dim, color) +
    paint(warnText, warn.tone, color) +
    paint(right, arrows ? gold : dim, color)
  );
}

function keyHints(s: State, width: number) {
  const { node, board, run } = s.row ?? {};
  const write = s.data.is_demo ? '' : '  r 提要求';
  if (s.view === 'work' && node)
    return width >= 88
      ? `Enter 跳到地图  v 源码  g 差异${write}  ? 帮助  q 退出`
      : width >= 72
        ? 'Enter 跳到地图  v 源码  ? 帮助  q 退出'
        : '? 帮助  q 退出';
  // The run row covers the phase, the current run pill and the step toggle, where Enter
  // does different things. d and e act the same on all of them.
  if (s.view === 'work' && run)
    return width >= 124
      ? '←↑↓→ 选阶段/模块  d 详情  e 明细  / 搜索  ? 帮助  q 退出'
      : width >= 88
        ? '←↑↓→ 选阶段/模块  d 详情  e 明细  ? 帮助  q 退出'
        : width >= 72
          ? 'd 详情  e 明细  ? 帮助  q 退出'
          : '? 帮助  q 退出';
  if (!node || !board) return width >= 72 ? '/ 搜索  ? 帮助  q 退出' : '? 帮助  q 退出';
  // Same branches as State.enter(): no loaded child opens the detail; a loaded child drills
  // unless it is this board or an ancestor, where Enter does nothing and d still works.
  const child = node.child_board_id;
  const enter =
    !child || !s.data.boards[child]
      ? 'Enter 详情'
      : child !== board.board_id && !s.stack.some((loc) => loc.board === child)
        ? 'Enter 下钻'
        : 'd 详情';
  return width >= 124
    ? `←↑↓→ 选卡片  ${enter}  v 源码  g 差异${write}  / 搜索  ? 帮助  q 退出`
    : width >= 88
      ? `${enter}  v 源码  g 差异${write}  ? 帮助  q 退出`
      : width >= 72
        ? `←↑↓→ 选卡片  ${enter}  ? 帮助  q 退出`
        : '? 帮助  q 退出';
}

function footer(s: State, width: number, color: boolean, y: number) {
  s.footerHits = [];
  const p = s.panel;
  // The workbench footer keeps its buttons: a message takes the left side instead.
  if (s.view === 'git' || p?.kind === 'tree' || p?.kind === 'commit' || p?.kind === 'confirm') {
    const g = gitHints(s, width);
    const message = s.notice;
    // A long message wins over the buttons on a narrow screen.
    const keys = message && displayWidth(message) + 12 > width - displayWidth(g.hints) ? '' : fit(g.hints, width);
    const room = width - displayWidth(keys);
    s.footerHits = keys ? hintRects(keys, room, y) : [];
    const left = paint(pad(message || g.summary, Math.max(0, room - (keys ? 1 : 0))), message ? gold : undefined, color);
    return left + (keys && room ? ' ' : '') + paint(keys, cyan, color);
  }
  if (s.notice) return paint(fit(s.notice, width), gold, color);
  const preview = s.previewRun;
  if (preview && !s.panel)
    return paint(fit(`Enter 切换到 ${preview.harness} · ${preview.title}`, width), cyan, color);
  const { node, board, run } = s.row ?? {};
  let summary = '';
  if (node && board)
    summary = [
      node.title,
      badges(s.data, board, node),
      node.current_task || node.detail?.summary || node.spec?.responsibility,
    ]
      .filter(Boolean)
      .join(' · ');
  else if (run) {
    const phase = run.phases?.[s.selectedPhaseIndex];
    summary = [
      `${status(run.status)} ${run.macro_summary || run.title}`,
      phase?.summary,
      run.touched_modules?.[0]?.title,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const hints = s.editing
    ? 'Enter 确定  Esc 取消'
    : !s.data.is_demo && s.panel?.kind === 'diff' && s.panel.review
      ? 'a 确认通过  x 还要再改  [ ] 切文件  Esc 返回'
      : s.panel
        ? '↑↓ 滚动  Esc 返回  q 退出'
        : keyHints(s, width);
  const keys = fit(hints, width);
  const room = width - displayWidth(keys);
  // Map footer hints are buttons too (v 源码, g 差异, r 提要求, …), except while editing.
  if (!s.editing && !p) s.footerHits = hintRects(keys, room, y);
  return pad(summary, Math.max(0, room - 1)) + (room ? ' ' : '') + paint(keys, cyan, color);
}

// Keep the margins of the underlying diagram visible. A wide grapheme cut by a
// modal border becomes blank cells, never half a glyph or a shifted border.
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
function margins(row: string, left: number, right: number) {
  let before = '',
    after = '',
    x = 0;
  for (const { segment } of graphemes.segment(stripAnsi(row))) {
    const end = x + displayWidth(segment);
    if (end <= left) before += segment;
    if (x >= right) after += segment;
    else if (end > right) after += ' '.repeat(end - right);
    x = end;
  }
  return [pad(before, left), after];
}

function overlay(s: State, out: string[], width: number, color: boolean, w: number, h: number) {
  const height = out.length;
  const x = Math.floor((width - w) / 2),
    y = Math.floor((height - h) / 2);
  const close = { x: x + w - 5, y, width: 3, height: 1 };
  s.modal = { box: { x, y, width: w, height: h }, close };
  const [title, ...body] = modalLines(s, w - 4, h - 1);
  const border = (text: string) => paint(text, cyan, color);
  const wall = border('│');
  for (let i = 0; i < h; i++) {
    const [before, after] = margins(out[y + i], x, x + w);
    const item = body[i - 1];
    const content =
      i === 0
        ? border('╭─' + pad(` ${title.text} `, w - 7, '─') + '[×]─╮')
        : i === h - 1
          ? border('╰' + '─'.repeat(w - 2) + '╯')
          : wall + ' ' + paint(pad(item?.text || '', w - 4), item?.tone, color) + ' ' + wall;
    out[y + i] = paint(before, dim, color) + content + paint(after, dim, color);
  }
}

export function render(s: State, cols: number, rows: number, color = false): string[] {
  const w = Math.min(cols - 2, Math.round(cols * 0.84));
  const h = Math.min(rows - 2, Math.round(rows * 0.84));
  s.modalTooSmall = w < 8 || h < 3;
  const height = Math.max(0, rows - 3);
  if (s.view === 'git') {
    s.canvas(cols, height, color);
    const out = [header(s, cols, color), context(s, cols, '', color), ...gitBody(s, cols, height, color)];
    while (out.length < rows - 1) out.push('');
    out.length = Math.max(0, rows - 1);
    out.push(footer(s, cols, color, rows - 1));
    s.modal = undefined;
    if (s.panel && s.modalTooSmall) {
      if (rows > 0) out[rows - 1] = paint(fit('窗口太小，按 Esc 关闭', cols), gold, color);
    } else if (s.panel) overlay(s, out, cols, color, Math.min(cols - 2, Math.round(cols * 0.84)), Math.min(rows - 2, Math.round(rows * 0.84)));
    return out.slice(0, rows);
  }
  const frame = height && cols ? s.canvas(cols, height, color) : undefined;
  const can = frame?.canScroll;
  const arrows = [can?.left && '◂', can?.right && '▸', can?.up && '▴', can?.down && '▾']
    .filter(Boolean)
    .join('');
  const out = [header(s, cols, color), context(s, cols, arrows, color)];
  const empty =
    s.view === 'work'
      ? ['尚无运行记录', '在项目中启动 Claude Code 或 Codex，工作阶段将在这里更新。']
      : [
          `还没有${labels[s.view]}图`,
          '在 AI 对话里请它用 Glasspipe 为当前项目画图。已有的代码线索可以按 / 搜索。',
        ];
  for (let i = 0; i < height; i++) {
    out.push(frame ? canvasLine(frame.lines[i], cols, color) : fit(empty[i - 1] || '', cols));
  }
  out.push(footer(s, cols, color, rows - 1));
  s.modal = undefined;
  if (s.panel && s.modalTooSmall) {
    if (rows > 0) out[rows - 1] = paint(fit('窗口太小，按 Esc 关闭', cols), gold, color);
  } else if (s.panel) overlay(s, out, cols, color, w, h);
  return out.slice(0, rows);
}
