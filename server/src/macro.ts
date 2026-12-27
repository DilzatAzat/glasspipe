import { effectiveAnchors } from './anchors.js';
import {
  boardDimension,
  type BoardDimension,
  type HarnessRun,
  type MacroPhase,
  type MacroPhaseKind,
  type ModuleActivity,
  type PipelineBoard,
  type RunSpan,
  type SpanStatus,
  type TouchedModule,
} from './types.js';

/**
 * Macro work white-box (docs/CONTRACT.md §6.4). Turns a run's raw steps (tool calls, shell
 * commands) into a few human phases ("调研与理解现状 → 改造核心代码 → 构建与测试验证"), the map
 * modules it touched, and one summary line. Pure: computed on every read, never stored, so
 * old runs.json files get it too.
 *
 * Phase titles, phase summaries and the run summary never contain raw commands: they are
 * built only from fixed phrases, stage names and module titles. The redacted command stays
 * in span.input_summary for troubleshooting.
 */

const MAX_SESSION_PHASES = 5;
const MAX_STAGE_PHASES = 6;
const MAX_NAMED_MODULES = 2;

// ---------------------------------------------------------------------------
// Classifying steps
// ---------------------------------------------------------------------------

/** First real command word of a shell line: skips `cd x &&`, env assignments, sudo/npx/env. */
function commandWords(cmd: string): string[] {
  const line = cmd
    .replace(/^\s*执行\s+/, '')
    .replace(/^(?:\s*(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|set\s+-[a-z]+)\s*(?:&&|;)\s*)+/, '')
    .replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, '')
    .trim();
  const words = line.split(/\s+/).filter(Boolean);
  while (words.length && ['sudo', 'env', 'time', 'npx', 'pnpm', 'yarn', 'bunx', 'uv', 'poetry'].includes(words[0]) && words.length > 1) {
    // Keep the package manager when its own command or options follow (pnpm -C web build).
    if (['pnpm', 'yarn'].includes(words[0]) && /^(run|test|build|lint|typecheck|exec|-)/.test(words[1] ?? '')) break;
    words.shift();
  }
  return words.map((w) => w.replace(/^["']|["']$/g, ''));
}

/** git global options that take the next word as their value (`git -C dir status`). */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);
/** npm / pnpm / yarn options before the command that take a value (`npm --prefix server run build`). */
const PM_VALUE_OPTS = new Set(['--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace', '-w']);

/**
 * Index of the first word after `start` that is not a global option. Options in `valueOpts`
 * consume the following word too; `--opt=value` and other flags (`--no-pager`, `--bare`,
 * `-p`) consume only themselves.
 */
function skipOptions(words: string[], start: number, valueOpts: Set<string>): number {
  let i = start;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    i += !w.includes('=') && valueOpts.has(w) ? 2 : 1;
  }
  return i;
}

const READ_ONLY_EXE = new Set([
  'rg', 'grep', 'ag', 'ack', 'sed', 'cat', 'ls', 'head', 'tail', 'find', 'fd', 'nl', 'less', 'more', 'bat', 'wc',
  'tree', 'stat', 'file', 'jq', 'awk', 'diff', 'cut', 'sort', 'uniq', 'realpath', 'pwd', 'which', 'echo',
]);
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'blame', 'branch', 'rev-parse', 'ls-files', 'grep', 'remote', 'describe']);
const REVIEW_GIT = new Set(['add', 'commit', 'push', 'tag', 'merge', 'rebase', 'cherry-pick', 'worktree', 'checkout', 'switch', 'stash']);

/**
 * explore: reading code (read/search tools, read-only git and shell commands).
 * implement: changing files. verify: builds, type checks, tests, linters, e2e runs.
 * review: committing / merging work. execute: running the app or other commands.
 */
export function classifyCommand(cmd: string): MacroPhaseKind {
  const w = commandWords(cmd);
  const exe = (w[0] ?? '').split('/').pop() ?? '';
  const sub = w[1] ?? '';
  const rest = w.slice(1).join(' ');
  if (!exe) return 'other';
  if (exe === 'sed' && /(^|\s)-i\b/.test(rest)) return 'implement';
  if (exe === 'git') {
    const gitSub = w[skipOptions(w, 1, GIT_VALUE_OPTS)] ?? '';
    if (READ_ONLY_GIT.has(gitSub)) return 'explore';
    if (REVIEW_GIT.has(gitSub)) return 'review';
    if (gitSub === 'apply') return 'implement';
    return 'execute';
  }
  if (READ_ONLY_EXE.has(exe)) return 'explore';
  // Build / test / check commands.
  if (/^(tsc|vitest|jest|mocha|pytest|playwright|eslint|prettier|ruff|mypy|cargo|go|gradle|mvn|make|tox|deno|bun)$/.test(exe)) {
    if (exe === 'cargo' || exe === 'go') return /^(build|test|check|vet|clippy)$/.test(sub) ? 'verify' : 'execute';
    if (exe === 'make' || exe === 'gradle' || exe === 'mvn') return /test|build|check|lint|verify|compile/.test(rest) || !sub ? 'verify' : 'execute';
    if (exe === 'deno' || exe === 'bun') return /^(test|check|lint)$/.test(sub) ? 'verify' : 'execute';
    return 'verify';
  }
  if (/^(npm|pnpm|yarn)$/.test(exe)) {
    // npm --prefix server run build, npm --prefix=server test, pnpm -C web build, yarn --cwd x lint
    const at = skipOptions(w, 1, PM_VALUE_OPTS);
    const cmd0 = w[at] ?? '';
    const script = cmd0 === 'run' || cmd0 === 'run-script' ? (w[skipOptions(w, at + 1, PM_VALUE_OPTS)] ?? '') : cmd0;
    return /^(build|test|typecheck|check|lint|e2e|verify|tsc|t)(:|$)/.test(script) ? 'verify' : 'execute';
  }
  if (/^(node|python3?|tsx|ts-node)$/.test(exe)) {
    // Test harnesses: *-it.mjs, *.test.*, *.spec.*, test_*.py, e2e scripts, smoke checks.
    if (/(-it|\.it|\.test|\.spec|_test|test_|e2e|smoke|check)[\w.-]*\.(m?[jt]s|cjs|py)\b|(^|\/)(tests?|e2e)\//.test(rest)) return 'verify';
    if (/\s-m\s+(pytest|unittest)\b/.test(` ${rest}`)) return 'verify';
    if (/^(-e|-c|--eval|-I)$/.test(sub)) return 'explore';
    return 'execute';
  }
  if (/^(curl|wget|http|httpie)$/.test(exe)) return 'verify';
  return 'execute';
}

/** Raw command behind a session step: the redacted label kept in input_summary. */
function rawCommand(span: RunSpan): string {
  return (span.input_summary ?? '').replace(/^\s*执行\s+/, '');
}

/** Macro kind of one step. */
export function spanKind(span: RunSpan): MacroPhaseKind {
  const stage = span.stage ?? '';
  if (span.tool_kind === 'cli') return classifyCommand(rawCommand(span) || span.tool_name);
  if (/读文件|搜索代码|列出/.test(stage)) return 'explore';
  if (/改文件|写文件/.test(stage)) return 'implement';
  if (span.tool_kind === 'file') {
    if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|write_file)$/i.test(span.tool_name)) return 'implement';
    return 'explore';
  }
  if (span.tool_kind === 'browser') return 'verify';
  if (span.tool_kind === 'http') return 'explore';
  if (span.tool_kind === 'mcp' || span.tool_kind === 'llm' || span.tool_kind === 'feishu' || span.tool_kind === 'db') return 'execute';
  return 'other';
}

// ---------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------

const ACTIVITY_RANK: Record<ModuleActivity, number> = {
  error: 6,
  retry: 5,
  running: 4,
  editing: 3,
  testing: 2,
  reading: 1,
  ok: 0,
};

function activityOf(span: RunSpan, kind: MacroPhaseKind): ModuleActivity {
  if (span.status === 'error') return 'error';
  if (span.status === 'retry') return 'retry';
  if (span.status === 'running') return 'running';
  if (kind === 'implement') return 'editing';
  if (kind === 'verify') return 'testing';
  if (kind === 'explore') return 'reading';
  return 'ok';
}

function covers(anchorPath: string, file: string): boolean {
  const a = anchorPath.replace(/\/+$/, '');
  return file === a || file.startsWith(`${a}/`);
}

interface ModuleRef {
  board_id: string;
  node_id: string;
  title: string;
  dimension: BoardDimension;
}

/**
 * Modules a step touches. A step linked to a node (explicitly, or matched by the watcher)
 * touches that node. An unlinked step touches the most specific nodes whose anchors cover
 * its files, in each view. Steps with neither touch nothing.
 */
function modulesOf(span: RunSpan, boards: Readonly<Record<string, PipelineBoard>>, index: FileIndex): ModuleRef[] {
  const out = new Map<string, ModuleRef>();
  const add = (board: PipelineBoard, nodeId: string) => {
    const node = board.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    out.set(`${board.board_id}:${node.id}`, {
      board_id: board.board_id,
      node_id: node.id,
      title: (node.short_title || node.title).trim(),
      dimension: boardDimension(board),
    });
  };
  if (span.board_id && span.node_id && boards[span.board_id]) add(boards[span.board_id], span.node_id);
  if (out.size === 0) for (const f of span.files ?? []) for (const [board, nodeId] of index.lookup(f)) add(board, nodeId);
  return [...out.values()];
}

/** file -> nodes whose anchors cover it; built once per enrich call. */
class FileIndex {
  private readonly anchors: Array<{ board: PipelineBoard; nodeId: string; path: string }> = [];
  private readonly cache = new Map<string, Array<[PipelineBoard, string]>>();

  constructor(boards: Readonly<Record<string, PipelineBoard>>) {
    for (const board of Object.values(boards).sort((a, b) => a.board_id.localeCompare(b.board_id))) {
      for (const node of board.nodes ?? []) {
        for (const a of effectiveAnchors(node)) this.anchors.push({ board, nodeId: node.id, path: a.path });
      }
    }
  }

  lookup(file: string): Array<[PipelineBoard, string]> {
    let hit = this.cache.get(file);
    if (!hit) {
      // Only the most specific anchors per board: a node on src/a.ts beats one on src/.
      const matched = this.anchors.filter((a) => covers(a.path, file));
      const depth = new Map<string, number>();
      for (const a of matched) depth.set(a.board.board_id, Math.max(depth.get(a.board.board_id) ?? 0, a.path.split('/').length));
      const seen = new Set<string>();
      hit = [];
      for (const a of matched) {
        if (a.path.split('/').length !== depth.get(a.board.board_id)) continue;
        const key = `${a.board.board_id}:${a.nodeId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hit.push([a.board, a.nodeId]);
      }
      this.cache.set(file, hit);
    }
    return hit;
  }
}

function mergeModules(into: Map<string, TouchedModule>, refs: ModuleRef[], activity: ModuleActivity): void {
  for (const m of refs) {
    const key = `${m.board_id}:${m.node_id}`;
    const prev = into.get(key);
    if (!prev) into.set(key, { ...m, activity, span_count: 1 });
    else {
      prev.span_count += 1;
      if (ACTIVITY_RANK[activity] > ACTIVITY_RANK[prev.activity]) prev.activity = activity;
    }
  }
}

/** Journey modules first, then by how often they were touched, then label. */
function sortModules(list: TouchedModule[]): TouchedModule[] {
  return [...list].sort(
    (a, b) =>
      Number(b.dimension === 'journey') - Number(a.dimension === 'journey') ||
      b.span_count - a.span_count ||
      a.title.localeCompare(b.title),
  );
}

/** 「A」「B」等 3 个模块 — the same module name from both views is named once. */
function moduleNames(modules: TouchedModule[]): { text: string; count: number } {
  const names = [...new Set(sortModules(modules).map((m) => m.title).filter(Boolean))];
  if (names.length === 0) return { text: '', count: 0 };
  const shown = names.slice(0, MAX_NAMED_MODULES).map((n) => `「${n}」`).join('');
  return { text: names.length > MAX_NAMED_MODULES ? `${shown}等 ${names.length} 个模块` : `${shown}${names.length > 1 ? `${names.length} 个模块` : '模块'}`, count: names.length };
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

const SESSION_TITLES: Record<MacroPhaseKind, string> = {
  explore: '调研与理解现状',
  implement: '改造核心代码',
  verify: '构建与测试验证',
  review: '整理与提交改动',
  execute: '运行与调试',
  other: '其他操作',
};

/**
 * Status of a phase from its steps, in order: running while any step runs; otherwise the
 * outcome of its last attempted step (a retry or error followed by success is ok); skipped
 * only when every step was skipped.
 */
function phaseStatus(statuses: SpanStatus[]): SpanStatus {
  if (statuses.includes('running')) return 'running';
  const attempted = statuses.filter((s) => s !== 'skipped');
  if (attempted.length === 0) return 'skipped';
  return attempted[attempted.length - 1];
}

/** Parses "1.8k tokens", "12 credits", "$0.40" into [amount, unit]; null when unparseable. */
function parseCost(label: string): [number, string] | null {
  const m = /^\s*(\$)?\s*([0-9]+(?:\.[0-9]+)?)\s*([kKmM])?\s*(.*?)\s*$/.exec(label);
  if (!m) return null;
  let n = Number(m[2]);
  if (m[3]) n *= m[3].toLowerCase() === 'k' ? 1e3 : 1e6;
  const unit = m[1] ? '$' : m[4];
  return Number.isFinite(n) ? [n, unit] : null;
}

/** Sum of cost labels when they share a unit, else the labels joined. */
function sumCost(labels: string[]): string | null {
  if (labels.length === 0) return null;
  if (labels.length === 1) return labels[0];
  const parsed = labels.map(parseCost);
  if (parsed.every((p) => p && p[1] === parsed[0]![1])) {
    const total = parsed.reduce((a, p) => a + p![0], 0);
    const unit = parsed[0]![1];
    if (unit === '$') return `$${total.toFixed(2)}`;
    const text = total >= 1e6 ? `${+(total / 1e6).toFixed(1)}M` : total >= 1e3 ? `${+(total / 1e3).toFixed(1)}k` : `${+total.toFixed(2)}`;
    return unit ? `${text} ${unit}` : text;
  }
  return [...new Set(labels)].join(' + ');
}

function spanDuration(span: RunSpan): number | null {
  if (span.duration_ms != null) return span.duration_ms;
  const a = Date.parse(span.started_at);
  const b = span.ended_at ? Date.parse(span.ended_at) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

interface Group {
  kind: MacroPhaseKind;
  /** api/mcp runs: the shared stage name. */
  stage?: string;
  spans: RunSpan[];
}

/**
 * Merges groups until at most `max` remain: the smallest group joins its smaller
 * neighbour, so phases stay in order and the big ones keep their identity.
 */
function squeeze(groups: Group[], max: number, pickKind: (a: Group, b: Group) => Group['kind']): Group[] {
  const list = [...groups];
  while (list.length > max) {
    let i = 0;
    for (let j = 1; j < list.length; j++) if (list[j].spans.length < list[i].spans.length) i = j;
    const left = i > 0 ? list[i - 1] : null;
    const right = i < list.length - 1 ? list[i + 1] : null;
    const into = !left ? i + 1 : !right ? i - 1 : left.spans.length <= right.spans.length ? i - 1 : i + 1;
    const [a, b] = into < i ? [list[into], list[i]] : [list[i], list[into]];
    const big = a.spans.length >= b.spans.length ? a : b;
    const merged: Group = { kind: pickKind(a, b), stage: big.stage, spans: [...a.spans, ...b.spans] };
    list.splice(Math.min(i, into), 2, merged);
  }
  return list;
}

/** How much a kind says about the work: changes outrank checks outrank reading. */
const KIND_WEIGHT: Record<MacroPhaseKind, number> = { implement: 5, verify: 4, review: 3, execute: 2, explore: 1, other: 0 };

/** Kind of a merged chunk: the kind with most steps; ties go to the weightier kind. */
function dominantKind(spans: RunSpan[]): MacroPhaseKind {
  const counts = new Map<MacroPhaseKind, number>();
  for (const s of spans) {
    const k = spanKind(s);
    if (k !== 'other') counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (counts.size === 0) return 'other';
  return [...counts].sort((a, b) => b[1] - a[1] || KIND_WEIGHT[b[0]] - KIND_WEIGHT[a[0]])[0][0];
}

function joinRuns(groups: Group[]): Group[] {
  const out: Group[] = [];
  for (const g of groups) {
    const last = out[out.length - 1];
    if (last && last.kind === g.kind) last.spans.push(...g.spans);
    else out.push({ ...g, spans: [...g.spans] });
  }
  return out;
}

/**
 * Session steps -> phases. A coding session reads as "look around, change things, check
 * them", so:
 * 1. Each step gets its kind; "other" steps take their neighbour's kind.
 * 2. Reading that happens between two edits (checking the next file while changing code) is
 *    part of the change, not a new round of research: explore runs sandwiched between
 *    implement runs fold into implementation.
 * 3. Consecutive steps of the same kind form one phase.
 * 4. With still more than MAX_SESSION_PHASES phases, the shortest phase folds into its
 *    shorter neighbour (keeping the merged chunk's dominant kind) until the limit is met.
 */
function sessionGroups(spans: RunSpan[]): Group[] {
  const kinds = spans.map(spanKind);
  for (let i = 0; i < kinds.length; i++) if (kinds[i] === 'other' && i > 0) kinds[i] = kinds[i - 1];
  for (let i = kinds.length - 2; i >= 0; i--) if (kinds[i] === 'other') kinds[i] = kinds[i + 1];
  // Step 2: explore between the first and last implement step of each implement stretch.
  // A stretch ends at a verify / review / execute step (the change is then being checked).
  let i = 0;
  while (i < kinds.length) {
    if (kinds[i] !== 'implement') {
      i += 1;
      continue;
    }
    let j = i;
    let lastEdit = i;
    while (j + 1 < kinds.length && (kinds[j + 1] === 'implement' || kinds[j + 1] === 'explore')) {
      j += 1;
      if (kinds[j] === 'implement') lastEdit = j;
    }
    for (let k = i; k <= lastEdit; k++) kinds[k] = 'implement';
    i = lastEdit + 1;
  }
  let groups: Group[] = [];
  spans.forEach((span, k) => {
    const last = groups[groups.length - 1];
    if (last && last.kind === kinds[k]) last.spans.push(span);
    else groups.push({ kind: kinds[k], spans: [span] });
  });
  while (groups.length > MAX_SESSION_PHASES) {
    let m = 0;
    for (let j = 1; j < groups.length; j++) {
      const shorter = groups[j].spans.length < groups[m].spans.length;
      const tieLighter = groups[j].spans.length === groups[m].spans.length && KIND_WEIGHT[groups[j].kind] < KIND_WEIGHT[groups[m].kind];
      if (shorter || tieLighter) m = j;
    }
    const left = m > 0 ? groups[m - 1] : null;
    const right = m < groups.length - 1 ? groups[m + 1] : null;
    const into = !left ? m + 1 : !right ? m - 1 : left.spans.length <= right.spans.length ? m - 1 : m + 1;
    const lo = Math.min(m, into);
    const merged = [...groups[lo].spans, ...groups[lo + 1].spans];
    groups.splice(lo, 2, { kind: dominantKind(merged), spans: merged });
    groups = joinRuns(groups);
  }
  return groups;
}

/** api/mcp steps: consecutive steps with the same stage form one phase. */
function stageGroups(spans: RunSpan[]): Group[] {
  const groups: Group[] = [];
  for (const span of spans) {
    const stage = span.stage?.trim() || '';
    const last = groups[groups.length - 1];
    if (last && (last.stage ?? '') === stage) last.spans.push(span);
    else groups.push({ kind: spanKind(span), stage, spans: [span] });
  }
  for (const g of groups) {
    // Phase kind: the most common step kind in the group.
    const counts = new Map<MacroPhaseKind, number>();
    for (const s of g.spans) counts.set(spanKind(s), (counts.get(spanKind(s)) ?? 0) + 1);
    g.kind = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  }
  return squeeze(groups, MAX_STAGE_PHASES, (a, b) => (a.spans.length >= b.spans.length ? a.kind : b.kind));
}

const VERBS: Record<MacroPhaseKind, [string, string]> = {
  // [running, finished]
  explore: ['正在查看', '查看了'],
  implement: ['正在修改', '修改了'],
  verify: ['正在验证', '验证了'],
  review: ['正在整理', '整理了'],
  execute: ['正在处理', '处理了'],
  other: ['正在处理', '处理了'],
};

function fileCount(spans: RunSpan[]): number {
  return new Set(spans.flatMap((s) => s.files ?? [])).size;
}

function phaseSummary(kind: MacroPhaseKind, spans: RunSpan[], modules: TouchedModule[], status: SpanStatus): string {
  const n = spans.length;
  const names = moduleNames(modules);
  const files = fileCount(spans);
  if (status === 'skipped') {
    // Every step was skipped: nothing was looked at or changed.
    return names.count > 0 ? `跳过了${names.text}相关的 ${n} 步操作` : `跳过了 ${n} 步操作`;
  }
  const running = status === 'running';
  const verb = VERBS[kind][running ? 0 : 1];
  const fileText = files > 0 ? `（${files} 个文件）` : '';
  const failed = status === 'error' ? '，有步骤失败' : status === 'retry' ? '，经过重试' : '';
  if (names.count > 0) return `${verb}${names.text}${fileText}${failed}`;
  if (kind === 'verify') return `${running ? '正在运行' : '运行了'} ${n} 次构建或测试${failed}`;
  if (files > 0) return `${verb} ${files} 个文件（暂未对应到地图模块）${failed}`;
  // No modules and no files: describe the steps themselves.
  //   running: 正在查看（1 步）   ok: 完成了 2 步操作   error: 执行了 2 步操作，有步骤失败
  if (running) return `${verb}（已进行 ${n} 步）`;
  return `${status === 'ok' ? '完成了' : '执行了'} ${n} 步操作${failed}`;
}

function buildPhases(groups: Group[], boards: Readonly<Record<string, PipelineBoard>>, index: FileIndex, session: boolean): {
  phases: MacroPhase[];
  modules: Map<string, TouchedModule>;
} {
  const all = new Map<string, TouchedModule>();
  const phases = groups.map((g, i): MacroPhase => {
    const local = new Map<string, TouchedModule>();
    for (const span of g.spans) {
      const kind = spanKind(span);
      const refs = modulesOf(span, boards, index);
      const act = activityOf(span, kind);
      mergeModules(local, refs, act);
      mergeModules(all, refs, act);
    }
    const status = phaseStatus(g.spans.map((s) => s.status));
    const modules = sortModules([...local.values()]);
    const durations = g.spans.map(spanDuration).filter((d): d is number => d != null);
    const costs = g.spans.map((s) => s.cost_label).filter((c): c is string => !!c);
    const title = session ? SESSION_TITLES[g.kind] : g.stage || SESSION_TITLES[g.kind];
    return {
      id: `PH-${String(i + 1).padStart(2, '0')}`,
      seq: i + 1,
      kind: g.kind,
      title,
      summary: phaseSummary(g.kind, g.spans, modules, status),
      status,
      modules,
      span_ids: g.spans.map((s) => s.id),
      duration_ms: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
      cost_label: sumCost(costs),
    };
  });
  return { phases, modules: all };
}

function runSummary(run: HarnessRun, phases: MacroPhase[], modules: TouchedModule[]): string {
  const names = moduleNames(modules);
  const current = phases[phases.length - 1];
  if (!current) return run.status === 'running' ? '已开始，等待第一步' : '没有记录步骤';
  const where = names.count > 0 ? `，涉及${names.text}` : '';
  if (run.status === 'running') {
    const curNames = moduleNames(current.modules);
    // "正在修改「项目管理」模块（第 2 / 2 阶段）" or, without modules, "正在构建与测试验证（第 3 阶段）".
    const doing = curNames.count > 0 ? `${VERBS[current.kind][0]}${curNames.text}` : `正在${current.title}`;
    return phases.length > 1 ? `${doing}（第 ${phases.length} 阶段）` : doing;
  }
  const outcome = run.status === 'ok' ? '完成' : run.status === 'error' ? '出错结束' : '已取消';
  const path = phases.map((p) => p.title).join(' → ');
  return `${outcome}：${path}${where}`;
}

// ---------------------------------------------------------------------------
// Clean titles for session steps
// ---------------------------------------------------------------------------

function filesPhrase(files: string[]): string {
  if (files.length === 0) return '';
  if (files.length <= 2) return files.join('、');
  return `${files[0]} 等 ${files.length} 个文件`;
}

/**
 * Plain-language title for a session step, from its kind and files only (the raw command
 * stays in input_summary). E.g. "查阅 server/src/watcher.ts、server/src/sessions.ts",
 * "执行项目构建与测试".
 */
export function sessionSpanTitle(span: RunSpan): string {
  const kind = spanKind(span);
  const files = filesPhrase(span.files ?? []);
  const stage = span.stage ?? '';
  switch (kind) {
    case 'explore':
      if (/搜索代码/.test(stage) || /^(rg|grep|ag|find|fd)\b/.test(rawCommand(span))) return files ? `搜索代码于 ${files}` : '搜索代码';
      return files ? `查阅 ${files}` : '查阅项目代码与状态';
    case 'implement':
      return files ? `${/写文件/.test(stage) ? '新建' : '修改'} ${files}` : '修改项目文件';
    case 'verify':
      return files ? `执行构建与测试（${files}）` : '执行项目构建与测试';
    case 'review':
      return '整理并提交改动';
    case 'execute':
      return files ? `运行命令（涉及 ${files}）` : '运行命令';
    default:
      return files ? `处理 ${files}` : '其他操作';
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Copy of `run` with phases, touched_modules and macro_summary filled in (and, for session
 * runs, plain step titles). Does not mutate its input.
 */
export function enrichRunMacro(run: HarnessRun, boards: Readonly<Record<string, PipelineBoard>>): HarnessRun {
  const spans = [...run.spans].sort((a, b) => a.seq - b.seq);
  const session = run.source === 'session';
  const index = new FileIndex(boards);
  const groups = spans.length === 0 ? [] : session ? sessionGroups(spans) : stageGroups(spans);
  const { phases, modules } = buildPhases(groups, boards, index, session);
  const touched = sortModules([...modules.values()]);
  const outSpans = session ? run.spans.map((s) => ({ ...s, title: sessionSpanTitle(s) })) : run.spans;
  return {
    ...run,
    spans: outSpans,
    phases,
    touched_modules: touched,
    macro_summary: runSummary(run, phases, touched),
  };
}
