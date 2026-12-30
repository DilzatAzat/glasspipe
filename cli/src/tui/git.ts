// V1.5 Git workbench and file tree: pure data shaping, no I/O and no terminal output.
import {
  dimension,
  type Board,
  type FileTree,
  type GitBranches,
  type GitDiff,
  type GitFileEntry,
  type GitLog,
  type GitStatus,
  type ModuleRef,
  type Snapshot,
  type TreeFile,
} from './model.js';

export type Rect = { x: number; y: number; width: number; height: number };
export type GitTab = 'changes' | 'branches' | 'log';
export const gitTabs: GitTab[] = ['changes', 'branches', 'log'];
export const gitTabLabels: Record<GitTab, string> = { changes: '变更', branches: '分支', log: '日志' };

export interface GitPreview {
  key: string;
  /** For a changed file: whether this is the staged side of its diff. */
  staged?: boolean;
  data?: GitDiff;
  error?: string;
  /** The workbench round the read belongs to; a placeholder from another round is never reused. */
  round?: number;
}
export interface GitState {
  tab: GitTab;
  status?: GitStatus;
  branches?: GitBranches;
  log?: GitLog;
  errors: Partial<Record<GitTab, string>>;
  /** A list kept on screen after its refresh failed or the repository moved under it. */
  stale: Partial<Record<GitTab, boolean>>;
  /** Bumped whenever status, branches or the log change: older hit areas are void. */
  epoch: number;
  index: Record<GitTab, number>;
  /** First visible row of each left panel; each panel scrolls on its own. */
  listScroll: Record<GitTab, number>;
  preview?: GitPreview;
  /** Which side of a file's diff the user chose with `t`; reset when the selection moves. */
  side?: { path: string; staged: boolean };
  diffScroll: number;
  diffMax: number;
  /**
   * Filled by the renderer (screen coordinates). Rows of every visible left panel, each with
   * the key of what it showed and the data epoch it was drawn from.
   */
  rows: (Rect & { index: number; tab: GitTab; key: string; epoch: number; check?: Rect })[];
  tabs: (Rect & { tab: GitTab })[];
  /** Left panel boxes (frame and title included): a click focuses, the wheel scrolls it. */
  panels: (Rect & { tab: GitTab })[];
  /** The preview box on the right (or below when narrow). */
  pane?: Rect;
  /** The read-only status box, when drawn. */
  statusBox?: Rect;
  /** Selection and height each panel was last drawn with: a wheel scroll survives redraws. */
  drawn: Partial<Record<GitTab, { sel: number; view: number }>>;
}
export const gitState = (): GitState => ({
  tab: 'changes',
  errors: {},
  stale: {},
  epoch: 0,
  index: { changes: 0, branches: 0, log: 0 },
  listScroll: { changes: 0, branches: 0, log: 0 },
  diffScroll: 0,
  diffMax: 0,
  rows: [],
  tabs: [],
  panels: [],
  drawn: {},
});
/** Rows a left panel lists, for selection bounds. */
export function gitSize(g: GitState, changes: number) {
  return { changes, branches: g.branches?.branches.length ?? 0, log: g.log?.commits.length ?? 0 };
}

export const moduleKey = (m: ModuleRef) => `${m.board_id}:${m.node_id}`;
function unique(modules: ModuleRef[] = []) {
  const seen = new Set<string>();
  return modules.filter((m) => m && !seen.has(moduleKey(m)) && seen.add(moduleKey(m)));
}
/** Architecture modules first: that map answers "which part of the system is this". */
function rank(boards: Snapshot['boards'], m: ModuleRef) {
  const board = boards[m.board_id];
  return !board ? 2 : dimension(board) === 'arch' ? 0 : 1;
}
export function primaryModule(boards: Snapshot['boards'], modules: ModuleRef[] = []) {
  return unique(modules)
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(boards, a.m) - rank(boards, b.m) || a.i - b.i)[0]?.m;
}
/** The live card title when the map has the module, else the title the server sent. */
export function moduleTitle(boards: Snapshot['boards'], m: ModuleRef) {
  const node = boards[m.board_id]?.nodes.find((n) => n.id === m.node_id);
  return node?.short_title || node?.title || m.title || m.node_id;
}

// ---- one changed file ----
export const fullyStaged = (f: GitFileEntry) => f.staged && !f.unstaged && !f.untracked;
export const hasWorkingChange = (f: GitFileEntry) => f.unstaged || f.untracked;
export const fileMark = (f: GitFileEntry) => (fullyStaged(f) ? '[●]' : f.staged ? '[◐]' : '[ ]');
const code = (c?: string) => (c && c !== ' ' && c !== '.' ? c : '');
/** One porcelain letter: `?` new file, else the working-tree code, else the staged one. */
export function fileCode(f: GitFileEntry) {
  if (f.untracked) return '?';
  return (f.unstaged ? code(f.working) : '') || code(f.index) || code(f.working) || 'M';
}
export function lineStats(f: { additions?: number; deletions?: number }) {
  return f.additions == null && f.deletions == null ? '' : `+${f.additions ?? 0} -${f.deletions ?? 0}`;
}
/** The identity a file row is drawn with: its row key and the parts of its state a write uses. */
export const fileKey = (rowKey: string, f: { staged: boolean; unstaged: boolean; untracked: boolean; index: string; working: string }) =>
  `${rowKey}|${f.staged ? 'S' : ''}${f.unstaged ? 'U' : ''}${f.untracked ? '?' : ''}|${f.index}${f.working}`;
export const filePath = (f: GitFileEntry) => (f.orig_path ? `${f.orig_path} → ${f.path}` : f.path);

// ---- 变更: changed files grouped by the module they belong to ----
export type ChangeRow =
  | { kind: 'group'; key: string; title: string; module?: ModuleRef; files: GitFileEntry[] }
  | { kind: 'file'; key: string; file: GitFileEntry; module?: ModuleRef };

/**
 * Every changed file appears under each module it belongs to; files without a module are
 * listed under 其他文件. No file of `git status` is ever left out.
 */
export function changeRows(status: GitStatus | undefined, boards: Snapshot['boards']): ChangeRow[] {
  if (!status?.is_git || !status.files?.length) return [];
  const groups = new Map<string, { module?: ModuleRef; files: GitFileEntry[]; rank: number; first: number }>();
  [...status.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .forEach((file, i) => {
      const modules = unique(file.modules);
      for (const module of modules.length ? modules : [undefined]) {
        const key = module ? moduleKey(module) : '';
        let group = groups.get(key);
        if (!group)
          groups.set(key, (group = { module, files: [], rank: module ? rank(boards, module) : 3, first: i }));
        group.files.push(file);
      }
    });
  const rows: ChangeRow[] = [];
  for (const [key, g] of [...groups].sort(([, a], [, b]) => a.rank - b.rank || a.first - b.first)) {
    const title = g.module ? moduleTitle(boards, g.module) : '其他文件';
    rows.push({ kind: 'group', key: `g:${key}`, title, module: g.module, files: g.files });
    for (const file of g.files) rows.push({ kind: 'file', key: `f:${key}:${file.path}`, file, module: g.module });
  }
  return rows;
}

/** Uncommitted files per map card, for the `✎N` / `●N` card badges. */
export type ChangeCounts = ReadonlyMap<string, { staged: number; unstaged: number }>;
export function moduleChanges(status: GitStatus | undefined): ChangeCounts {
  const out = new Map<string, { staged: number; unstaged: number }>();
  if (!status?.is_git) return out;
  for (const f of status.files ?? [])
    for (const m of unique(f.modules)) {
      const c = out.get(moduleKey(m)) ?? { staged: 0, unstaged: 0 };
      if (f.staged) c.staged++;
      if (hasWorkingChange(f)) c.unstaged++;
      out.set(moduleKey(m), c);
    }
  return out;
}

/** Compact top-bar badge: `⎇ main ↑1 ✎3 ●2`. Empty outside a Git repository. */
export function gitBadge(status?: GitStatus) {
  if (!status?.is_git) return '';
  const name = status.detached || !status.branch ? (status.head?.slice(0, 7) ?? '无分支') : status.branch;
  const parts = [`⎇ ${name}`];
  if (status.ahead) parts.push(`↑${status.ahead}`);
  if (status.behind) parts.push(`↓${status.behind}`);
  const dirty = status.unstaged_count + status.untracked_count;
  if (dirty) parts.push(`✎${dirty}`);
  if (status.staged_count) parts.push(`●${status.staged_count}`);
  return parts.join(' ');
}

// ---- 文件树 ----
export type TreeMode = 'module' | 'dir';
export interface TreePanel {
  kind: 'tree';
  mode: TreeMode;
  filter: string;
  filtering: boolean;
  index: number;
  scroll: number;
  folded: Set<string>;
  data?: FileTree;
  loading?: boolean;
  error?: string;
  /** No tree endpoint: only files the maps point at are known. */
  fallback?: boolean;
  /** Body line → row index (or the view switch), filled by the renderer. */
  hits: (number | 'mode' | undefined)[];
}
export type TreeRow =
  | { kind: 'group'; key: string; title: string; count: number; module?: ModuleRef; open: boolean }
  | { kind: 'dir'; key: string; name: string; depth: number; open: boolean }
  | { kind: 'file'; key: string; file: TreeFile; name: string; depth: number };

/** Files the maps link to, used when the service has no tree endpoint. */
function mapFiles(s: Snapshot) {
  const files = new Map<string, TreeFile>();
  for (const board of Object.values(s.boards))
    for (const node of board.nodes) {
      const info = s.node_freshness?.[`${board.board_id}:${node.id}`];
      const sources = info?.resolved_anchors?.length ? info.resolved_anchors : (node.anchors ?? []);
      for (const a of sources) {
        if (!a.path || a.kind === 'directory') continue;
        const file = files.get(a.path) ?? { path: a.path, modules: [] };
        file.modules.push({ board_id: board.board_id, node_id: node.id, title: node.short_title || node.title });
        files.set(a.path, file);
      }
    }
  return [...files.values()];
}

/** Repository files with live Git marks: the latest status wins over the tree's own. */
export function treeFiles(tree: FileTree | undefined, s: Snapshot, status?: GitStatus): TreeFile[] {
  const files = new Map<string, TreeFile>();
  for (const f of tree?.files ?? mapFiles(s))
    files.set(f.path, { ...f, modules: unique(f.modules), ...(status?.is_git && { git_status: undefined, staged: false, unstaged: false }) });
  if (status?.is_git)
    for (const f of status.files ?? []) {
      const prev = files.get(f.path);
      files.set(f.path, {
        path: f.path,
        git_status: fileCode(f),
        staged: f.staged,
        unstaged: hasWorkingChange(f),
        modules: unique([...(prev?.modules ?? []), ...(f.modules ?? [])]),
      });
    }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}
/**
 * The tree's Git mark from either form of `git_status`: one letter (merged from a fresh
 * status) or a two-character porcelain `XY` straight from /api/tree. `?` new file, the
 * working-tree letter for an unstaged change, `●` staged only, blank when clean.
 */
export function treeMark(f: TreeFile) {
  const code = f.git_status ?? '';
  const blank = (c?: string) => !c || c === ' ' || c === '.';
  if (code === '?' || code === '??') return '?';
  const [x, y] = code.length === 2 ? [code[0], code[1]] : [undefined, code || undefined];
  const unstaged = f.unstaged ?? (code.length === 2 ? !blank(y) : !!code && !f.staged);
  const staged = f.staged ?? (code.length === 2 && !blank(x) && x !== '?');
  if (unstaged) return (!blank(y) && y) || (!blank(x) && x) || 'M';
  return staged ? '●' : ' ';
}

export function treeRows(
  files: TreeFile[],
  mode: TreeMode,
  filter: string,
  folded: ReadonlySet<string>,
  boards: Snapshot['boards'],
): TreeRow[] {
  const query = filter.trim().toLowerCase();
  const titles = (f: TreeFile) => unique(f.modules).map((m) => moduleTitle(boards, m));
  const match = (f: TreeFile) =>
    !query || f.path.toLowerCase().includes(query) || titles(f).some((t) => t.toLowerCase().includes(query));
  const shown = files.filter(match);
  const rows: TreeRow[] = [];
  if (mode === 'module') {
    const groups = new Map<string, { module?: ModuleRef; files: TreeFile[]; rank: number; first: number }>();
    shown.forEach((file, i) => {
      const modules = unique(file.modules);
      for (const module of modules.length ? modules : [undefined]) {
        const key = module ? moduleKey(module) : '';
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { module, files: [], rank: module ? rank(boards, module) : 3, first: i }));
        g.files.push(file);
      }
    });
    for (const [key, g] of [...groups].sort(([, a], [, b]) => a.rank - b.rank || a.first - b.first)) {
      const id = `g:${key}`;
      // A filter shows every match, whatever was folded before.
      const open = !!query || !folded.has(id);
      const title = g.module ? moduleTitle(boards, g.module) : '未归类文件';
      rows.push({ kind: 'group', key: id, title, count: g.files.length, module: g.module, open });
      if (open)
        for (const file of g.files) rows.push({ kind: 'file', key: `${id}:${file.path}`, file, name: file.path, depth: 1 });
    }
    return rows;
  }
  type Dir = { dirs: Map<string, Dir>; files: TreeFile[] };
  const root: Dir = { dirs: new Map(), files: [] };
  for (const file of shown) {
    const parts = file.path.split('/');
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.dirs.has(part)) dir.dirs.set(part, { dirs: new Map(), files: [] });
      dir = dir.dirs.get(part)!;
    }
    dir.files.push(file);
  }
  const walk = (dir: Dir, prefix: string, depth: number) => {
    for (const [name, child] of [...dir.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      const key = `d:${prefix}${name}`;
      const open = !!query || !folded.has(key);
      rows.push({ kind: 'dir', key, name, depth, open });
      if (open) walk(child, `${prefix}${name}/`, depth + 1);
    }
    for (const file of dir.files)
      rows.push({ kind: 'file', key: `f:${file.path}`, file, name: file.path.slice(prefix.length), depth });
  };
  walk(root, '', 0);
  return rows;
}
