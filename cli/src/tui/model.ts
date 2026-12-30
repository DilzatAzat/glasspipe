// Wire fields consumed by the terminal. The CLI must compile and ship independently of server/src.
export type View = 'work' | 'journey' | 'arch' | 'git';
/** The map views Tab cycles through. The Git workbench has its own Tab (sub-tabs). */
export const views: View[] = ['work', 'journey', 'arch'];
/** Every top-bar tab, in key order: 1 2 3 4. */
export const tabViews: View[] = ['work', 'journey', 'arch', 'git'];
export const labels = { work: '工作白盒', journey: '用户全流程', arch: '系统架构', git: 'Git' };
export interface Source {
  path: string;
  text?: string;
  symbol?: string;
  focus_line?: number;
  line?: number;
  kind?: string;
}
export interface Step {
  id: string;
  title: string;
  short_title?: string;
  kind?: string;
  child_board_id?: string;
  layer?: string;
  outcome?: string;
  trigger?: string;
  spec?: { responsibility?: string };
  detail?: { summary?: string };
  state_effect?: string;
  return_target?: string;
  planned?: boolean;
  current_task?: string;
  assignee?: string;
  trace?: { stage: string; title: string; detail?: string }[];
  anchors?: Source[];
  error_cases?: { condition: string; code?: string; message: string }[];
}
export interface Board {
  board_id: string;
  title: string;
  dimension?: string;
  view_mode?: string;
  parent_board_id?: string;
  synced_at_commit?: string;
  nodes: Step[];
  edges: { source: string; target: string; label?: string; kind?: string }[];
}
export interface Mark {
  id: string;
  revision: number;
  state: string;
  board_id: string;
  node_id: string;
  instruction: string;
  result_summary?: string;
  base_commit?: string;
  files_changed?: string[];
  anchors?: Source[];
}
export interface Draft {
  board_id: string;
  node_id: string;
  instruction: string;
  scope_label: string;
  error_case_index?: number;
  target_message?: string;
}
export interface Run {
  id: string;
  harness: string;
  title: string;
  updated_at: string;
  status: string;
  macro_summary?: string;
  phases?: { kind: string; title: string; status: string; summary: string; detail?: string }[];
  touched_modules?: {
    board_id: string;
    node_id: string;
    title: string;
    activity: string;
    span_count: number;
  }[];
  spans: {
    tool_name: string;
    title: string;
    status: string;
    input_summary?: string;
    output_summary?: string;
  }[];
}
export interface Snapshot {
  instance_id: string;
  stream_id: string;
  seq: number;
  project_id: string;
  project_name: string;
  is_demo: boolean;
  boards: Record<string, Board>;
  runs: Run[];
  requests: Mark[];
  index_state?: string;
  node_freshness: Record<string, Freshness>;
  live_activity?: {
    node_matches: Record<string, { is_actively_touched?: boolean; dirty_files: string[] }>;
  } | null;
}
export interface Freshness {
  state: string;
  /** Why the server classified the node this way, e.g. 源码路径不存在：src/a.ts. */
  reason?: string;
  baseline_commit?: string;
  resolved_anchors: Source[];
}
export interface Hit {
  board_id?: string;
  node_id?: string;
  node_title?: string;
  snippet: string;
  anchor?: Source;
}
export interface Preview {
  kind: string;
  content: string;
  start_line: number;
  focus_line?: number;
  entries?: Source[];
  truncated: boolean;
}
export interface Diff {
  path: string;
  diff: string;
  truncated: boolean;
  stats: { additions: number; deletions: number };
}
export type Row = {
  key: string;
  label: string;
  board?: Board;
  node?: Step;
  run?: Run;
  depth?: number;
  group?: string;
  branch?: boolean;
  links?: string[];
};
export const dimension = (b: Board): View =>
  (b.dimension ?? (b.board_id === 'journey' ? 'journey' : 'architecture')) === 'journey' ? 'journey' : 'arch';
export function root(s: Snapshot, view: View) {
  const boards = Object.values(s.boards).filter((b) => dimension(b) === view);
  return (
    boards.find((b) => b.board_id === (view === 'journey' ? 'journey' : 'live')) ??
    boards.find((b) => !b.parent_board_id) ??
    boards[0]
  );
}
export const initialView = (s: Snapshot): View =>
  s.runs.length ? 'work' : root(s, 'journey') || !root(s, 'arch') ? 'journey' : 'arch';
export const status = (value: string) =>
  ({ running: '●', ok: '✓', error: '!', cancelled: '×', retry: '↻', skipped: '–' })[value] ?? '○';
const phases: Record<string, string> = {
  explore: '调研',
  implement: '改造',
  verify: '验证',
  review: '审阅',
  execute: '执行',
  other: '其他',
};
export function track(run: Run) {
  return (
    run.phases
      ?.map(
        (p, i) =>
          `${i < 20 ? String.fromCodePoint(0x2460 + i) : i + 1} ${phases[p.kind] ?? p.title}${status(p.status)}`,
      )
      .join(' → ') || '等待首个工作阶段'
  );
}
export function workRows(s: Snapshot, active?: string): Row[] {
  const runs = [...s.runs].sort(
    (a, b) =>
      Number(b.status === 'running') - Number(a.status === 'running') ||
      b.updated_at.localeCompare(a.updated_at),
  );
  const open = runs.find((r) => r.id === active) ?? runs[0];
  const rows: Row[] = [];
  for (const run of runs) {
    rows.push({ key: run.id, run, label: `${status(run.status)} ${run.harness} · ${run.title}` });
    if (run !== open) continue;
    for (const mod of run.touched_modules ?? []) {
      const board = s.boards[mod.board_id];
      const node = board?.nodes.find((n) => n.id === mod.node_id);
      rows.push({
        key: JSON.stringify([run.id, mod.board_id, mod.node_id]),
        board,
        node,
        run,
        label: `  ↳ ${mod.title} · ${mod.span_count} 步`,
      });
    }
  }
  return rows;
}
export const nodeKey = (board: Board, node: Step) => `${board.board_id}:${node.id}`;
export function marks(s: Snapshot, board: Board, node: Step) {
  return s.requests.filter(
    (r) => r.board_id === board.board_id && r.node_id === node.id && r.state !== 'done',
  );
}
export function planned(s: Snapshot, b: Board, n: Step) {
  return n.planned || s.node_freshness[nodeKey(b, n)]?.state === 'planned';
}
/** Drift as the live-sync hook sees it: planned and unverified nodes never count. */
export type Drift = 'missing' | 'stale';
export function drift(s: Snapshot, b: Board, n: Step): Drift | undefined {
  if (s.is_demo || n.planned) return undefined;
  const state = s.node_freshness?.[nodeKey(b, n)]?.state;
  return state === 'missing' || state === 'stale' ? state : undefined;
}
export const driftLabels: Record<Drift, string> = { missing: '源码缺失', stale: '源码已变' };
export const syncPrompt = '用 Glasspipe check_drift 并把看板同步到最新源码';
export interface DriftSummary {
  missing: number;
  stale: number;
  ok: number;
  /** First drifted node in board order, missing before stale. */
  first?: { board: Board; node: Step };
}
export function driftSummary(s: Snapshot): DriftSummary {
  const out: DriftSummary = { missing: 0, stale: 0, ok: 0 };
  if (s.is_demo) return out;
  let firstStale: DriftSummary['first'];
  for (const board of Object.values(s.boards))
    for (const node of board.nodes) {
      const d = drift(s, board, node);
      if (d === 'missing') {
        out.missing += 1;
        out.first ??= { board, node };
      } else if (d === 'stale') {
        out.stale += 1;
        firstStale ??= { board, node };
      } else if (!node.planned && s.node_freshness?.[nodeKey(board, node)]?.state === 'ok') out.ok += 1;
    }
  out.first ??= firstStale;
  return out;
}
/** `⚠ 12 源码缺失 · 46 源码已变`, or '' when nothing drifted. */
export function driftText(d: DriftSummary) {
  const parts = [d.missing && `${d.missing} 源码缺失`, d.stale && `${d.stale} 源码已变`].filter(Boolean);
  return parts.length ? `⚠ ${parts.join(' · ')}` : '';
}
export function badges(s: Snapshot, b: Board, n: Step, withDrift = true) {
  const key = nodeKey(b, n);
  const live = s.live_activity?.node_matches[key];
  const tasks = marks(s, b, n);
  return [
    planned(s, b, n) ? '规划中' : '',
    ((d) => (d && withDrift ? driftLabels[d] : ''))(drift(s, b, n)),
    n.state_effect === 'return'
      ? `↺ 回到${n.return_target || '上一步'}`
      : n.state_effect === 'inline'
        ? '⟳ 原地生效'
        : n.state_effect === 'silent'
          ? '静默忽略'
          : '',
    tasks.some((r) => r.state === 'review') ? 'AI 待确认' : tasks.length ? 'AI 待办' : '',
    live?.is_actively_touched || live?.dirty_files?.length ? '近期编辑' : '',
    // A child board that is not loaded cannot be entered: show nothing rather than promise a drill.
    n.child_board_id && s.boards[n.child_board_id] ? `子流程 +${s.boards[n.child_board_id].nodes.length}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function mapRows(s: Snapshot, board: Board, folded: Set<string>): Row[] {
  const tree = board.view_mode === 'tree' || (!board.view_mode && dimension(board) === 'journey');
  const nodes = new Map(board.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, Board['edges']>();
  const incoming = new Set<string>();
  for (const edge of board.edges) {
    if (!nodes.has(edge.target) || !nodes.has(edge.source)) continue;
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
    incoming.add(edge.target);
  }
  const seen = new Set<string>(),
    rows: Row[] = [];
  // Visit folded descendants too, so they don't reappear as roots in the orphan/cycle pass.
  function visit(n: Step, depth = 0, hidden = false, group?: string, via?: string) {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    const edges = outgoing.get(n.id) ?? [];
    const key = nodeKey(board, n),
      branch = tree && !!edges.length;
    const links = edges.map(
      (e) =>
        `${e.kind === 'deploy' ? '部署' : e.kind === 'call' ? '调用' : ''}${e.label || ''} → ${nodes.get(e.target)!.title}`,
    );
    const prefix = tree
      ? '  '.repeat(Math.min(8, depth)) + (branch ? (folded.has(key) ? '▸ ' : '▾ ') : '· ')
      : '';
    const label = [
      prefix + (via ? `${via} › ` : '') + (n.short_title || n.title),
      badges(s, board, n),
      !tree && links.join('  '),
    ]
      .filter(Boolean)
      .join('  ');
    if (!hidden) rows.push({ key, board, node: n, label, depth, branch, group, links });
    if (tree)
      for (const e of edges)
        visit(nodes.get(e.target)!, depth + 1, hidden || folded.has(key), undefined, e.label);
  }
  if (tree) {
    for (const n of board.nodes) if (!incoming.has(n.id)) visit(n);
    for (const n of board.nodes) visit(n);
  } else {
    const layers = new Map<string, Step[]>();
    for (const n of board.nodes) {
      const layer = n.layer || '模块';
      if (!layers.has(layer)) layers.set(layer, []);
      layers.get(layer)!.push(n);
    }
    for (const [layer, list] of layers) list.forEach((n, i) => visit(n, 0, false, i ? undefined : layer));
  }
  return rows;
}

// ---- Git workbench and file tree (V1.5) ----
export interface ModuleRef {
  board_id: string;
  node_id: string;
  title: string;
}
export interface GitFileEntry {
  path: string;
  index: string;
  working: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  orig_path?: string;
  additions?: number;
  deletions?: number;
  modules: ModuleRef[];
}
export interface GitStatus {
  is_git: boolean;
  branch: string | null;
  head: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  staged_count: number;
  unstaged_count: number;
  untracked_count: number;
  files: GitFileEntry[];
}
export interface GitDiff extends Diff {
  staged?: boolean;
  commit?: string | null;
  has_changes?: boolean;
  files_changed?: { path: string; status: string; additions: number; deletions: number }[];
}
export interface GitBranches {
  is_git: boolean;
  current: string | null;
  branches: {
    name: string;
    current: boolean;
    head: string;
    subject: string;
    upstream?: string;
    ahead: number;
    behind: number;
  }[];
  /** A bare repository's own entry has neither a branch nor a HEAD. */
  worktrees: { path: string; branch: string | null; head: string | null; current: boolean }[];
}
export interface GitCommit {
  hash: string;
  short_hash: string;
  subject: string;
  author: string;
  relative_time: string;
  files: string[];
  modules: ModuleRef[];
}
export interface GitLog {
  is_git: boolean;
  commits: GitCommit[];
}
export interface TreeFile {
  path: string;
  git_status?: string;
  staged?: boolean;
  unstaged?: boolean;
  modules: ModuleRef[];
}
export interface FileTree {
  truncated: boolean;
  total: number;
  files: TreeFile[];
}
