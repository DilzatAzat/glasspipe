import { badges, labels, marks, status, track, views } from './model.js';
import type { State } from './state.js';
import { displayWidth, stripAnsi, truncateWidth, wrapWidth } from './width.js';

type Line = { text: string; tone?: string };
const cyan = '1;36',
  dim = '90',
  green = '32',
  red = '31',
  selected = '1;30;46',
  gold = '33';
const line = (text: string, tone?: string): Line => ({ text, tone });
// Project data (including diff and tool output) is text, never terminal control input.
function clean(s: string) {
  return stripAnsi(s)
    .replace(/\t/g, '  ')
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/锚\u70b9/g, '代码位置')
    .replace(/处待\u6838对/g, '处需复查')
    .replace(/定位\u5931效/g, '位置已变化')
    .replace(/扫描\u53d1现/g, '识别到')
    .replace(/分支\u7eed接/g, '后续分支')
    .replace(/任务\u5305/g, '工作项')
    .replace(/存为\u5907忘/g, '记录');
}
const fit = (s: string, width: number) => truncateWidth(clean(s), width);
const wrap = (s: string, width: number, tone?: string) =>
  wrapWidth(clean(s), width).map((t) => line(t, tone));
const clamp = (n: number, end: number) => Math.max(0, Math.min(n, end));

function primary(state: State, width: number, height: number) {
  const { rows, data, board, view } = state;
  const out: Line[] = [];
  const heading =
    view === 'work'
      ? `运行记录  ${data.runs.length}`
      : state.stack.length
        ? state.stack.map((loc) => data.boards[loc.board].title).join(' › ')
        : board?.title || labels[view];
  const head = [line(heading, cyan)];
  if (!rows.length)
    return [
      ...head,
      line(''),
      line(view === 'work' ? '尚无运行记录' : `还没有${labels[view]}图`),
      ...wrap(
        view === 'work'
          ? '在项目中启动 Claude Code 或 Codex，工作阶段将在这里更新。'
          : '在 AI 对话里请它用 Glasspipe 为当前项目画图。已有的代码线索可以按 / 搜索。',
        width,
        dim,
      ),
    ];
  const layers = rows.flatMap((r) => (r.group ? [r.group] : []));
  if (layers.length > 1) head.push(line(layers.join(' → '), dim));
  let focus = 0;
  for (const [i, row] of rows.entries()) {
    if (row.group) out.push(line(`─ ${row.group}`, cyan));
    const active = i === state.index;
    if (active) focus = out.length;
    out.push(line((active ? '› ' : '  ') + row.label, active ? selected : undefined));
    if (row.run && row.key === row.run.id && row.run === state.row?.run) {
      const run = row.run;
      out.push(...wrap(track(run), width, cyan).slice(0, 3));
      out.push(...wrap(run.macro_summary || run.title, width).slice(0, 3));
      out.push(line(`涉及模块  ${run.touched_modules?.length ?? 0}    e 查看明细`, dim));
    }
  }
  const room = Math.max(0, height - head.length);
  const start = clamp(focus - Math.floor(room / 3), out.length - room);
  return [...head, ...out.slice(start, start + room)];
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
    add(badges(data, board, node), gold);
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
    const result = [...wrap(run.macro_summary || run.title, width, cyan), line('')];
    for (const p of run.phases ?? []) {
      result.push(...wrap(`${status(p.status)} ${p.title}`, width, cyan), ...wrap(p.summary, width));
    }
    result.push(line('涉及模块', cyan));
    for (const m of run.touched_modules ?? []) result.push(...wrap(`${m.title} · ${m.span_count} 步`, width));
    return result;
  }
  return [line('暂无详情')];
}

const help = [
  '1 工作白盒   2 用户全流程   3 系统架构',
  'Tab 切换视图    j/k 或 ↓/↑ 移动',
  'Enter / l / → 下钻、跳转模块或查看详情',
  'h / ← 折叠或返回   Esc 先关闭面板再返回',
  'd 详情与黑盒透视    e 展开或收起原始步骤',
  'v 源码    g git diff    [ / ] 切换文件',
  'j/k 滚动面板    PgUp/PgDn 翻页',
  'r 提要求    Tab 切换提示范围    Enter 提交',
  'n 切换待确认项    a 确认通过    x 还要再改',
  '/ 全局搜索    Enter 查找或跳转    退格编辑',
  'R 重新扫描    ? 帮助    q / Ctrl-C 退出',
];
function secondary(s: State, width: number, height: number) {
  const p = s.panel;
  let title = '详情',
    body: Line[] = [];
  if (p?.kind === 'help') {
    title = '快捷键';
    body = help.flatMap((h) => wrap(h, width));
  } else if (p?.kind === 'compose' || p?.kind === 'search') {
    title = p.kind === 'compose' ? '提要求' : '全局搜索';
    const input = wrap(`› ${p.text}▏`, width);
    if (p.kind === 'compose') {
      const n = p.target.node;
      body.push(line(n.title, cyan), line('Tab 切换范围 · Enter 提交 · Esc 取消', dim));
      body.push(
        ...wrap(`范围：${n.error_cases?.[p.scope - 1]?.message ?? '整个步骤'}`, width, gold).slice(0, 3),
      );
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
  } else if (p?.kind === 'spans') {
    title = '原始步骤 · e 收起';
    for (const span of s.row?.run?.spans ?? []) {
      body.push(...wrap(`${status(span.status)} ${span.tool_name} · ${span.title}`, width, cyan));
      for (const v of [span.input_summary, span.output_summary]) if (v) body.push(...wrap(v, width));
    }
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
          body.push(
            line(`${focus ? '>' : ' '} ${String(n).padStart(4)} │ ${value}`, focus ? cyan : undefined),
          );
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

export function render(s: State, cols: number, rows: number, color = false): string[] {
  const paint = (item: Line | undefined, width: number, pad = false) => {
    const text = fit(item?.text || '', width);
    const value = pad ? text + ' '.repeat(width - displayWidth(text)) : text;
    return color && item?.tone ? `\x1b[${item.tone}m${value}\x1b[0m` : value;
  };
  const wide = cols >= 96,
    left = Math.floor((cols - 3) / 2),
    height = Math.max(0, rows - 5);
  const a = primary(s, wide ? left : cols, height);
  const b = wide || s.panel ? secondary(s, wide ? cols - left - 3 : cols, height) : [];
  const statusText = s.data.is_demo ? '示例只读' : !color ? '快照' : s.connected ? '● 实时' : '○ 重连中';
  const brand = `Glasspipe  ${statusText}  │  `;
  const out = [
    paint(line(brand + s.data.project_name, cyan), cols),
    paint(line(views.map((v, i) => `${v === s.view ? '▸' : ' '}${i + 1} ${labels[v]}`).join('  ')), cols),
    paint(line('─'.repeat(cols), dim), cols),
  ];
  for (let i = 0; i < height; i++)
    out.push(
      wide
        ? paint(a[i], left, true) + paint(line(' │ ', dim), 3) + paint(b[i], cols - left - 3)
        : paint((s.panel ? b : a)[i], cols),
    );
  const footer = s.editing
    ? 'Enter 确定  Esc 取消'
    : !s.data.is_demo && s.panel?.kind === 'diff' && s.panel.review
      ? 'a 确认通过  x 还要再改   [ ] 切文件   Esc 返回'
      : s.panel
        ? '↑↓ 滚动  Esc 返回  ? 帮助  q 退出'
        : `↑↓ 移动  Enter 进入  d 详情  v 源码  g 差异${s.data.is_demo ? '' : '  r 提要求'}  / 搜索  ? 帮助  q 退出`;
  out.push(
    paint(line(s.notice || '─'.repeat(cols), s.notice ? gold : dim), cols),
    paint(
      line(
        cols < 80 && !s.panel
          ? `d 详情 v 源码 g 差异${s.data.is_demo ? '' : ' r 提要求'} / 搜索 ? 帮助 q 退`
          : footer,
        cyan,
      ),
      cols,
    ),
  );
  return out.slice(0, rows);
}
