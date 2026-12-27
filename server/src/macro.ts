import { NodeIndex } from './nodeindex.js';
import {
  boardDimension,
  type BoardDimension,
  type HarnessRun,
  type LiveActivity,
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

/** Commands that only set things up (directories, env, output) and say nothing about the work. */
const NEUTRAL_EXE = new Set(['mkdir', 'echo', 'printf', 'true', 'false', ':', 'export', 'set', 'unset', 'cd', 'pushd', 'popd', 'sleep', 'clear', 'touch', 'chmod', 'rm', 'trap', 'wait', 'exit', 'source', '.', 'date', 'whoami', 'uname', 'printenv', 'id', 'hostname', 'basename', 'dirname', 'tput', 'type', 'command']);

/** Weight of a kind when several segments of one command line disagree. */
const SEGMENT_WEIGHT: Record<MacroPhaseKind | 'neutral', number> = {
  implement: 6,
  verify: 5,
  review: 4,
  execute: 3,
  explore: 2,
  other: 1,
  neutral: 0,
};

/**
 * Splits a shell line into simple commands: on `&&`, `||`, `;`, `|`, `&` and newlines
 * outside quotes, with heredoc bodies removed, `$(…)` / backtick contents added as their
 * own commands, and `for … do X done` / `while … do X done` / `if … then X fi` reduced to
 * their inner commands.
 */
export function splitCommands(line: string): string[] {
  const text = line
    .replace(/^\s*执行\s+/, '')
    // heredoc bodies are script text, not commands
    .replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, ' ');
  const out: string[] = [];
  const subs: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') {
        cur += c + (text[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '$' && text[i + 1] === '(') {
      // $( … ) with nesting
      let depth = 1;
      let j = i + 2;
      for (; j < text.length && depth > 0; j++) {
        if (text[j] === '(') depth += 1;
        else if (text[j] === ')') depth -= 1;
      }
      subs.push(text.slice(i + 2, j - 1));
      cur += 'SUBST';
      i = j - 1;
      continue;
    }
    if (c === '`') {
      const j = text.indexOf('`', i + 1);
      if (j > i) {
        subs.push(text.slice(i + 1, j));
        cur += 'SUBST';
        i = j;
        continue;
      }
    }
    const two = text.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      out.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (c === ';' || c === '|' || c === '\n' || (c === '&' && text[i + 1] !== '>' && text[i - 1] !== '>')) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur);
  const commands: string[] = [];
  for (let seg of [...out, ...subs.flatMap(splitCommands)]) {
    seg = seg.trim();
    // Loop / branch keywords: keep the command they introduce.
    // Whole words only: "find" must not lose its "fi", "door" its "do". A leading "(" / "{"
    // (subshell, group) and a trailing ")" / "}" are dropped too.
    seg = seg
      .replace(/^(?:(?:do|then|else|elif)\b|[{(])\s*/, '')
      .replace(/^(?:done|fi|esac)\b\s*/, '')
      .replace(/\s*[)}]$/, '')
      .trim();
    if (!seg || /^(for|while|until|if|case|select)\b/.test(seg)) continue; // the loop header itself
    if (/^(done|fi|esac|then|do|else)$/.test(seg)) continue;
    commands.push(seg);
  }
  return commands;
}

/** True for `> /tmp/…`, `>> /dev/null`, `tee /tmp/…`: output written outside the project. */
function writesScratch(cmd: string): boolean {
  return /(^|\s)(\d?>>?|tee(\s+-a)?\s)\s*["']?(\/tmp\/|\/dev\/null|\/private\/tmp\/|\/var\/folders\/|\$TMPDIR)/.test(cmd);
}

/**
 * Kind of one shell line. Each simple command is classified on its own and the line takes
 * the weightiest kind (implement > verify > review > execute > explore). Set-up commands
 * (mkdir, echo, export, a `cat > /tmp/x` scratch file…) are neutral: a line made only of
 * them is "other", which then follows its neighbouring steps.
 */
export function classifyCommand(cmd: string): MacroPhaseKind {
  let best: MacroPhaseKind | 'neutral' = 'neutral';
  for (const part of splitCommands(cmd)) {
    const k = classifySimple(part);
    if (SEGMENT_WEIGHT[k] > SEGMENT_WEIGHT[best]) best = k;
  }
  return best === 'neutral' ? 'other' : best;
}

/** Kind of one simple command (no `&&`, `|`, `;`). */
function classifySimple(cmd: string): MacroPhaseKind | 'neutral' {
  // Only a redirect (`< list.txt` after `done`) or only variable assignments: no command.
  if (/^\s*\d?[<>]/.test(cmd) || /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s*)+$/.test(cmd)) return 'neutral';
  const w = commandWords(cmd);
  const exe = (w[0] ?? '').split('/').pop() ?? '';
  const sub = w[1] ?? '';
  const rest = w.slice(1).join(' ');
  if (!exe || exe.startsWith('SUBST')) return 'neutral';
  // `cat > file` / `tee file` write a file: scratch output outside the project is set-up,
  // a file inside the project is a change.
  if (exe === 'cat' || exe === 'tee' || exe === 'printf' || exe === 'echo') {
    if (writesScratch(cmd)) return 'neutral';
    if (exe === 'tee' || /(^|\s)\d?>>?\s*\S/.test(cmd)) return 'implement';
  }
  // A script piped in on stdin (`python3 -`, `node -`, usually a heredoc): what it does is in
  // the script, which session summaries cut off. Neutral, so it follows its neighbours.
  if (/^(python3?|node|tsx|bash|sh|zsh|ruby|perl)$/.test(exe) && w.slice(1).every((x) => /^-/.test(x)) && w.includes('-')) return 'neutral';
  if (NEUTRAL_EXE.has(exe)) return 'neutral';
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
  if (span.tool_kind === 'cli') {
    const k = classifyCommand(rawCommand(span) || span.tool_name);
    // A reported step named by its tool ("check_drift") rather than a shell line.
    return k === 'execute' || k === 'other' ? (intentOf(`${stage} ${span.tool_name}`) ?? k) : k;
  }
  if (/读文件|搜索代码|列出/.test(stage)) return 'explore';
  if (/改文件|写文件/.test(stage)) return 'implement';
  if (span.tool_kind === 'file') {
    if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|write_file)$/i.test(span.tool_name)) return 'implement';
    return 'explore';
  }
  if (span.tool_kind === 'browser') return 'verify';
  // Reported steps (MCP tools, HTTP calls, DB, LLM): the stage and tool names say what kind
  // of work it is; fall back to the tool kind.
  const named = intentOf(`${stage} ${span.tool_name}`);
  if (named) return named;
  if (span.tool_kind === 'http') return 'explore';
  if (span.tool_kind === 'mcp' || span.tool_kind === 'llm' || span.tool_kind === 'feishu' || span.tool_kind === 'db') return 'execute';
  return 'other';
}

/** Kind suggested by step names ("自检", "check_drift" -> verify; "写入地图", "upsert_nodes" -> implement). */
function intentOf(text: string): MacroPhaseKind | null {
  if (/自检|校验|核对|验证|测试|质检|门禁|\b(check|verify|test|lint|validate|assert|drift)/i.test(text)) return 'verify';
  if (/写入|修改|更新|创建|新建|生成|保存|提交代码|\b(write|upsert|sync|create|update|insert|put|patch|delete|save|apply)/i.test(text)) return 'implement';
  if (/提交|合并|发布|\b(commit|merge|push|publish|release)/i.test(text)) return 'review';
  if (/读取|查询|查看|搜索|获取|读代码|调研|\b(get|read|list|search|query|fetch|find|lookup|context)/i.test(text)) return 'explore';
  return null;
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

interface ModuleRef {
  board_id: string;
  node_id: string;
  title: string;
  dimension: BoardDimension;
  /** Matched by shared directory, not by an anchor covering the file. */
  inferred: boolean;
}

/**
 * Modules a step touches, and the files no anchor covers:
 * 1. A step linked to a node (explicitly, or by the watcher) touches that node.
 * 2. Otherwise each file touches the most specific nodes whose anchors cover it.
 * 3. A step that reached no node that way falls back to the nodes anchored in the nearest
 *    directory of its uncovered files, marked inferred.
 * Uncovered files are returned either way, so the phase can say they are not on the map.
 */
function modulesOf(span: RunSpan, boards: Readonly<Record<string, PipelineBoard>>, index: NodeIndex): { refs: ModuleRef[]; unmapped: string[] } {
  const out = new Map<string, ModuleRef>();
  const unmapped: string[] = [];
  const add = (board: PipelineBoard, nodeId: string, inferred: boolean) => {
    const node = board.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const key = `${board.board_id}:${node.id}`;
    const prev = out.get(key);
    // A real anchor match beats an inferred one for the same node.
    if (prev && !prev.inferred) return;
    out.set(key, { board_id: board.board_id, node_id: node.id, title: (node.short_title || node.title).trim(), dimension: boardDimension(board), inferred });
  };
  const linked = !!(span.board_id && span.node_id && boards[span.board_id]);
  if (linked) add(boards[span.board_id!], span.node_id!, false);
  for (const f of span.files ?? []) {
    const exact = index.lookup(f);
    if (exact.length > 0) {
      // A linked step stays on its node; an unlinked one lights every node covering the file.
      if (!linked) for (const [b, n] of exact) add(b, n, false);
    } else unmapped.push(f);
  }
  // Directory fallback only when nothing else placed the step on the map.
  if (out.size === 0) for (const f of unmapped) for (const [b, n] of index.nearest(f)) add(b, n, true);
  return { refs: [...out.values()], unmapped };
}

function mergeModules(into: Map<string, TouchedModule>, refs: ModuleRef[], activity: ModuleActivity): void {
  for (const { inferred, ...m } of refs) {
    const key = `${m.board_id}:${m.node_id}`;
    const prev = into.get(key);
    if (!prev) into.set(key, { ...m, activity, span_count: 1, ...(inferred ? { inferred: true } : {}) });
    else {
      prev.span_count += 1;
      if (ACTIVITY_RANK[activity] > ACTIVITY_RANK[prev.activity]) prev.activity = activity;
      // Once any step reaches the module through a real anchor, it is no longer a guess.
      if (!inferred) delete prev.inferred;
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

/**
 * api/mcp steps.
 * - Steps with stages: consecutive steps with the same stage form one phase titled by it.
 *   If that gives more than MAX_STAGE_PHASES phases, neighbouring phases of the same kind
 *   merge first (the bigger one names the result), then the usual squeeze applies.
 * - Steps without any stage: grouped by kind like a session (without the read-between-edits
 *   rule), so a harness that reports no stages still gets readable phases.
 */
function stageGroups(spans: RunSpan[]): Group[] {
  const kindOf = (g: Group) => dominantKind(g.spans);
  if (spans.every((s) => !s.stage?.trim())) {
    const groups: Group[] = [];
    for (const span of spans) {
      const k = spanKind(span);
      const last = groups[groups.length - 1];
      if (last && (last.kind === k || k === 'other')) last.spans.push(span);
      else groups.push({ kind: k, spans: [span] });
    }
    return squeeze(joinRuns(groups), MAX_STAGE_PHASES, (a, b) => dominantKind([...a.spans, ...b.spans]));
  }
  let groups: Group[] = [];
  for (const span of spans) {
    const stage = span.stage?.trim() || '';
    const last = groups[groups.length - 1];
    if (last && (last.stage ?? '') === stage) last.spans.push(span);
    else groups.push({ kind: spanKind(span), stage, spans: [span] });
  }
  for (const g of groups) g.kind = kindOf(g);
  // Same-kind neighbours merge only while there are too many phases, smallest pair first,
  // so "飞书入口 → 读取文档 → 读取表格" can become one look-up phase but distinct stages
  // within the limit stay as reported.
  while (groups.length > MAX_STAGE_PHASES) {
    let pick = -1;
    for (let i = 0; i + 1 < groups.length; i++) {
      if (groups[i].kind !== groups[i + 1].kind) continue;
      const size = groups[i].spans.length + groups[i + 1].spans.length;
      if (pick < 0 || size < groups[pick].spans.length + groups[pick + 1].spans.length) pick = i;
    }
    if (pick < 0) break;
    const [a, b] = [groups[pick], groups[pick + 1]];
    const big = a.spans.length >= b.spans.length ? a : b;
    groups.splice(pick, 2, { kind: a.kind, stage: big.stage, spans: [...a.spans, ...b.spans] });
  }
  return squeeze(groups, MAX_STAGE_PHASES, (a, b) => dominantKind([...a.spans, ...b.spans]));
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

/** Short verbs for the compact phase line: [running, finished]. */
const SHORT_VERBS: Record<MacroPhaseKind, [string, string]> = {
  explore: ['正在查看', '查看'],
  implement: ['正在修改', '修改'],
  verify: ['正在验证', '验证'],
  review: ['正在整理', '整理'],
  execute: ['正在处理', '处理'],
  other: ['正在处理', '处理'],
};

export const PHASE_SUMMARY_MAX = 16;
export const RUN_SUMMARY_MAX = 40;

/** Cuts to `max` characters (counting CJK as one), adding "…" when cut. */
function fit(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

function moduleCount(modules: TouchedModule[]): number {
  return new Set(modules.map((m) => m.title).filter(Boolean)).size;
}

/**
 * One short line for a narrow phase card: verb and counts only, never module names (the
 * card lists them as chips). At most PHASE_SUMMARY_MAX characters, e.g. "查看 2 个模块 · 4 个文件",
 * "修改 2 个模块", "运行 2 次测试 · 1 次失败", "正在查看 3 个文件".
 */
function phaseSummary(kind: MacroPhaseKind, spans: RunSpan[], modules: TouchedModule[], status: SpanStatus): string {
  const n = spans.length;
  if (status === 'skipped') return `跳过 ${n} 步`;
  const running = status === 'running';
  const failures = spans.filter((s) => s.status === 'error').length;
  const tail = status === 'error' ? ` · ${failures || 1} 次失败` : status === 'retry' ? ' · 有重试' : '';
  if (kind === 'verify') return fit(`${running ? '正在运行' : '运行'} ${n} 次检查${tail}`, PHASE_SUMMARY_MAX);
  const verb = SHORT_VERBS[kind][running ? 0 : 1];
  const mods = moduleCount(modules);
  const files = fileCount(spans);
  const parts: string[] = [];
  if (mods > 0) parts.push(`${verb} ${mods} 个模块`);
  if (files > 0) parts.push(mods > 0 ? `${files} 个文件` : `${verb} ${files} 个文件`);
  if (parts.length === 0) parts.push(running ? `${verb}（${n} 步）` : `${verb} ${n} 步`);
  // Drop the file count first when the line would not fit.
  let line = parts.join(' · ') + tail;
  if ([...line].length > PHASE_SUMMARY_MAX && parts.length > 1) line = parts[0] + tail;
  return fit(line, PHASE_SUMMARY_MAX);
}

/**
 * Full sentence for a tooltip: the modules by name, files not on the map, failures.
 * E.g. "查看了「项目管理」「HTTP / WS」2 个模块（4 个文件），另有 1 个文件未上图".
 */
function phaseDetail(kind: MacroPhaseKind, spans: RunSpan[], modules: TouchedModule[], status: SpanStatus, unmapped: number): string {
  const n = spans.length;
  if (status === 'skipped') return `跳过了 ${n} 步操作`;
  const running = status === 'running';
  const verb = VERBS[kind][running ? 0 : 1];
  const names = moduleNames(modules);
  const files = fileCount(spans);
  const fileText = files > 0 ? `（${files} 个文件）` : '';
  const guessed = modules.some((m) => m.inferred) ? '，按所在目录推断' : '';
  const off = unmapped > 0 ? `，另有 ${unmapped} 个文件未上图` : '';
  const failed = status === 'error' ? '，有步骤失败' : status === 'retry' ? '，经过重试' : '';
  let head: string;
  if (names.count > 0) head = `${verb}${names.text}${fileText}${guessed}`;
  else if (kind === 'verify') head = `${running ? '正在运行' : '运行了'} ${n} 次构建或测试`;
  else if (files > 0) head = `${verb} ${files} 个文件`;
  else head = running ? `${verb}（已进行 ${n} 步）` : `${status === 'ok' ? '完成了' : '执行了'} ${n} 步操作`;
  return `${head}${names.count > 0 ? off : ''}${failed}`;
}

function buildPhases(groups: Group[], boards: Readonly<Record<string, PipelineBoard>>, index: NodeIndex, session: boolean): {
  phases: MacroPhase[];
  modules: Map<string, TouchedModule>;
  unmapped: Set<string>;
} {
  const all = new Map<string, TouchedModule>();
  const allUnmapped = new Set<string>();
  const phases = groups.map((g, i): MacroPhase => {
    const local = new Map<string, TouchedModule>();
    const unmapped = new Set<string>();
    for (const span of g.spans) {
      const kind = spanKind(span);
      const { refs, unmapped: off } = modulesOf(span, boards, index);
      const act = activityOf(span, kind);
      mergeModules(local, refs, act);
      mergeModules(all, refs, act);
      for (const f of off) {
        unmapped.add(f);
        allUnmapped.add(f);
      }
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
      detail: phaseDetail(g.kind, g.spans, modules, status, unmapped.size),
      status,
      modules,
      span_ids: g.spans.map((s) => s.id),
      duration_ms: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
      cost_label: sumCost(costs),
    };
  });
  return { phases, modules: all, unmapped: allUnmapped };
}

/** 「A」「B」 (and "等 N 个模块" past two), sized to fit `room` characters. */
function namesFitting(modules: TouchedModule[], room: number): string {
  const names = [...new Set(sortModules(modules).map((m) => m.title).filter(Boolean))];
  if (names.length === 0) return '';
  for (const k of [Math.min(2, names.length), 1]) {
    const shown = names.slice(0, k).map((n) => `「${n}」`).join('');
    const text = names.length > k ? `${shown}等 ${names.length} 个模块` : shown;
    if ([...text].length <= room) return text;
  }
  // Even one full name does not fit: shorten it rather than drop it.
  const more = names.length > 1 ? `等 ${names.length} 个模块` : '';
  const left = room - [...more].length - 2;
  return left >= 4 ? `「${fit(names[0], left)}」${more}` : `${names.length} 个模块`;
}

/**
 * One line that says what the run did or is doing, without repeating the phase cards
 * (at most RUN_SUMMARY_MAX characters):
 *   running:  正在修改「项目管理」等 2 个模块（第 2/3 阶段）
 *   ok:       修改了「项目管理」「HTTP / WS」，构建与测试通过
 *   explore:  调研了「网页端」等 2 个模块，未改动代码
 *   error:    在「接口调用」出错：「找不到仓库或路径 (404)」
 *   cancelled: 已取消：修改了「项目管理」
 */
function runSummary(run: HarnessRun, phases: MacroPhase[], modules: TouchedModule[], unmapped: number): string {
  if (phases.length === 0) return run.status === 'running' ? '已开始，等待第一步' : '没有记录步骤';
  const lastOf = (k: MacroPhaseKind) => [...phases].reverse().find((p) => p.kind === k);
  const changed = phases.filter((p) => p.kind === 'implement');
  const changedModules = changed.flatMap((p) => p.modules);
  const verify = lastOf('verify');
  const say = (head: string, mods: TouchedModule[], tail = '') => {
    const room = RUN_SUMMARY_MAX - [...head].length - [...tail].length;
    const names = namesFitting(mods, room);
    return fit(`${head}${names}${tail}`, RUN_SUMMARY_MAX);
  };

  if (run.status === 'running') {
    const current = phases[phases.length - 1];
    const step = phases.length > 1 ? `（第 ${phases.length}/${phases.length} 阶段）` : '';
    if (current.modules.length > 0) return say(SHORT_VERBS[current.kind][0], current.modules, step);
    // The current phase has no module yet: name what the run has changed (or looked at) so far.
    if (changedModules.length > 0) return say(`${SHORT_VERBS[current.kind][0]}，已修改`, changedModules, step);
    if (modules.length > 0) return say(`${SHORT_VERBS[current.kind][0]}，已涉及`, modules, step);
    return fit(`${current.kind === 'verify' ? '正在构建与测试' : SHORT_VERBS[current.kind][0] + '项目代码'}${step}`, RUN_SUMMARY_MAX);
  }

  if (run.status === 'error') {
    const failed = [...phases].reverse().find((p) => p.status === 'error') ?? phases[phases.length - 1];
    const where = `在「${fit(failed.title, 10)}」出错`;
    return failed.modules.length > 0 ? say(`${where}：`, failed.modules) : where;
  }

  const prefix = run.status === 'cancelled' ? '已取消：' : '';
  const verdict = verify ? (verify.status === 'ok' ? '，构建与测试通过' : verify.status === 'error' ? '，测试未通过' : '，测试有重试') : '';
  const offMap = unmapped > 0 && modules.length === 0 ? `，${unmapped} 个文件未上图` : '';
  if (changed.length > 0) {
    if (changedModules.length > 0) return say(`${prefix}修改了`, changedModules, verdict);
    return fit(`${prefix}修改了 ${new Set(changed.flatMap((p) => p.span_ids)).size} 处代码${verdict}${offMap}`, RUN_SUMMARY_MAX);
  }
  const explored = phases.filter((p) => p.kind === 'explore').flatMap((p) => p.modules);
  if (phases.every((p) => p.kind === 'explore' || p.kind === 'other')) {
    if (explored.length > 0) return say(`${prefix}调研了`, explored, '，未改动代码');
    return fit(`${prefix}调研了项目代码，未改动代码${offMap}`, RUN_SUMMARY_MAX);
  }
  // Checks, reviews or other work without edits.
  if (run.source !== 'session') {
    // A reported pipeline: its own stage names are the most telling words.
    const passed = run.status === 'ok' ? `${phases.length} 个阶段全部通过` : `完成 ${phases.length} 个阶段`;
    return modules.length > 0 ? say(`${prefix}${passed}，涉及`, modules) : fit(`${prefix}${passed}：${phases[0].title} → ${phases[phases.length - 1].title}`, RUN_SUMMARY_MAX);
  }
  const main = verify ?? phases[phases.length - 1];
  if (main.kind === 'verify') return fit(`${prefix}${main.status === 'ok' ? '构建与测试通过' : '构建与测试未通过'}`, RUN_SUMMARY_MAX);
  if (modules.length > 0) return say(`${prefix}${SHORT_VERBS[main.kind][1]}了`, modules, verdict);
  return fit(`${prefix}${main.title}${verdict}${offMap}`, RUN_SUMMARY_MAX);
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
  const index = new NodeIndex(boards);
  const groups = spans.length === 0 ? [] : session ? sessionGroups(spans) : stageGroups(spans);
  const { phases, modules, unmapped } = buildPhases(groups, boards, index, session);
  const touched = sortModules([...modules.values()]);
  const outSpans = session ? run.spans.map((s) => ({ ...s, title: sessionSpanTitle(s) })) : run.spans;
  return {
    ...run,
    spans: outSpans,
    phases,
    touched_modules: touched,
    macro_summary: runSummary(run, phases, touched, unmapped.size),
  };
}

/**
 * Files local AI sessions touched recently that no map anchor covers, most touched first.
 * These are where the map is out of date; mapping prompts hand them to the agent.
 */
export function unmappedHotFiles(
  activity: LiveActivity | null | undefined,
  boards: Readonly<Record<string, PipelineBoard>>,
  limit = 15,
): Array<{ path: string; touches: number }> {
  const index = new NodeIndex(boards);
  const counts = new Map<string, number>();
  for (const e of activity?.live_events ?? []) {
    for (const f of e.files) if (index.lookup(f).length === 0) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([p, touches]) => ({ path: p, touches }));
}
