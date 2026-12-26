import { spawn } from 'node:child_process';
import { effectiveAnchors } from './anchors.js';
import { findMatches, type ProjectFiles } from './files.js';
import type { CodeAnchor, NodeFreshness, PipelineBoard, PipelineNode, ResolvedAnchor } from './types.js';

/**
 * Zero-LLM anchor resolution and drift detection (docs/CONTRACT.md §3.1).
 *
 * One scan runs a fixed number of git commands regardless of node count:
 * `rev-parse HEAD`, `status --porcelain`, `rev-parse --show-toplevel`, and one
 * `diff --name-only <baseline>..HEAD` per distinct baseline commit.
 */

const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BYTES = 4 * 1024 * 1024;
const MAX_MATCH_LINES = 50;
export const PLANNED_REASON = '规划中 · 尚未绑定源码';

function git(cwd: string, args: string[]): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', ['-C', cwd, ...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      });
    } catch {
      resolve({ code: null, stdout: '' });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), GIT_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => {
      size += c.length;
      if (size > GIT_MAX_BYTES) child.kill('SIGKILL');
      else chunks.push(c);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: '' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

/** Repo-relative paths from `git status --porcelain -z`, relative to `prefix` inside the repo. */
function parseStatus(out: string): string[] {
  const files: string[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    files.push(e.slice(3));
    if (e[0] === 'R' || e[0] === 'C') i += 1;
  }
  return files;
}

export interface GitState {
  head: string | null;
  /** Paths relative to project_dir. */
  dirty: Set<string>;
  /** baseline commit -> paths (relative to project_dir) changed in baseline..HEAD; null if baseline is unknown. */
  changedSince: Map<string, Set<string> | null>;
}

/** project_dir may be a subfolder of the git repo; git reports paths from the repo top. */
function relativize(paths: string[], prefix: string): string[] {
  if (!prefix) return paths;
  return paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
}

export async function readGitState(projectDir: string, baselines: string[]): Promise<GitState> {
  const [head, prefixRes, status] = await Promise.all([
    git(projectDir, ['rev-parse', 'HEAD']),
    git(projectDir, ['rev-parse', '--show-prefix']),
    git(projectDir, ['-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall']),
  ]);
  const headCommit = head.code === 0 ? head.stdout.trim() || null : null;
  const prefix = prefixRes.code === 0 ? prefixRes.stdout.trim() : '';
  const dirty = new Set(status.code === 0 ? relativize(parseStatus(status.stdout), prefix) : []);
  const changedSince = new Map<string, Set<string> | null>();
  if (headCommit) {
    const distinct = [...new Set(baselines.filter((b) => b && b !== headCommit))];
    await Promise.all(
      distinct.map(async (b) => {
        const res = await git(projectDir, ['-c', 'core.quotePath=false', 'diff', '--name-only', `${b}..HEAD`]);
        changedSince.set(b, res.code === 0 ? new Set(relativize(res.stdout.split('\n').filter(Boolean), prefix)) : null);
      }),
    );
  }
  return { head: headCommit, dirty, changedSince };
}

function touches(paths: Set<string>, anchorPath: string, isDir: boolean): boolean {
  if (!isDir) return paths.has(anchorPath);
  const prefix = `${anchorPath}/`;
  for (const p of paths) if (p.startsWith(prefix)) return true;
  return false;
}

const ISSUE_NO_FILE = '文件不存在';
const ISSUE_TEXT_MISSING = '未找到目标文本';
const ISSUE_SYMBOL_MISSING = '未找到目标符号';
const ISSUE_TEXT_MISSING_SYMBOL_FOUND = '未找到目标文本（符号仍存在，不能代替文本证据）';
const ISSUE_UNCHECKED = '文件过大或不是文本，未校验目标文本';
const MISSING_ISSUES = new Set([ISSUE_TEXT_MISSING, ISSUE_SYMBOL_MISSING, ISSUE_TEXT_MISSING_SYMBOL_FOUND]);

/**
 * What the repository says about one path/symbol/text target. Holds facts only, never a
 * node's anchor id or note, because several nodes share one cached resolution.
 */
interface Resolution {
  kind: ResolvedAnchor['kind'];
  exists: boolean;
  focus_line?: number;
  match_lines?: number[];
  issue?: string;
}

async function resolveTarget(files: ProjectFiles, anchor: CodeAnchor): Promise<Resolution> {
  let info;
  try {
    info = await files.resolve(anchor.path);
  } catch {
    return { kind: 'missing', exists: false, issue: ISSUE_NO_FILE };
  }
  if (info.isDir) return { kind: 'directory', exists: true };
  if (!anchor.text && !anchor.symbol) return { kind: 'file', exists: true };

  const text = await files.readText(anchor.path);
  // The file is there but its content was not checked: neither ok nor missing.
  if (!text) return { kind: 'file', exists: true, issue: ISSUE_UNCHECKED };

  // Text and symbol are checked separately: a symbol hit never stands in for a deleted text.
  const textHits = anchor.text ? findMatches(text.lines, anchor.text, undefined, MAX_MATCH_LINES) : [];
  const symbolHits = anchor.symbol ? findMatches(text.lines, undefined, anchor.symbol, MAX_MATCH_LINES) : [];
  if (anchor.text && textHits.length === 0) {
    return { kind: 'file', exists: true, issue: symbolHits.length > 0 ? ISSUE_TEXT_MISSING_SYMBOL_FOUND : ISSUE_TEXT_MISSING };
  }
  if (anchor.symbol && symbolHits.length === 0) return { kind: 'file', exists: true, issue: ISSUE_SYMBOL_MISSING };
  const lines = [...new Set([...textHits, ...symbolHits].map((m) => m.line))].sort((a, b) => a - b).slice(0, MAX_MATCH_LINES);
  // Focus on the text evidence when there is some (an error message), else the symbol.
  const focus = (textHits[0] ?? symbolHits[0]).line;
  return { kind: 'file', exists: true, match_lines: lines, focus_line: focus };
}

/** The node's own anchor fields (id, note) on top of the shared facts. */
function toResolved(anchor: CodeAnchor, r: Resolution): ResolvedAnchor {
  return {
    ...(anchor.id ? { anchor_id: anchor.id } : {}),
    path: anchor.path,
    ...(anchor.symbol ? { symbol: anchor.symbol } : {}),
    ...(anchor.text ? { text: anchor.text } : {}),
    ...(anchor.note ? { note: anchor.note } : {}),
    kind: r.kind,
    exists: r.exists,
    ...(r.focus_line !== undefined ? { focus_line: r.focus_line } : {}),
    ...(r.match_lines ? { match_lines: [...r.match_lines] } : {}),
    ...(r.issue ? { issue: r.issue } : {}),
  };
}

export interface FreshnessResult {
  head_commit: string | null;
  node_freshness: Record<string, NodeFreshness>;
  stale_count: number;
  missing_count: number;
  ok_count: number;
}

/** Freshness for every node on every board. Never throws. */
export async function computeFreshness(
  boards: Readonly<Record<string, PipelineBoard>>,
  files: ProjectFiles | null,
  projectDir: string | null,
): Promise<FreshnessResult> {
  const result: FreshnessResult = { head_commit: null, node_freshness: {}, stale_count: 0, missing_count: 0, ok_count: 0 };
  const entries: Array<{ key: string; board: PipelineBoard; node: PipelineNode; anchors: CodeAnchor[] }> = [];
  for (const [boardId, board] of Object.entries(boards)) {
    for (const node of board.nodes ?? []) {
      entries.push({ key: `${boardId}:${node.id}`, board, node, anchors: effectiveAnchors(node) });
    }
  }
  if (!files || !projectDir) {
    for (const e of entries) {
      result.node_freshness[e.key] = { state: 'unverified', reason: '示例项目不校验源码', resolved_anchors: [] };
    }
    return result;
  }

  const baselines = entries.map((e) => e.node.verified_at_commit || e.board.synced_at_commit || '').filter(Boolean);
  const gitState = await readGitState(projectDir, baselines).catch(
    (): GitState => ({ head: null, dirty: new Set(), changedSince: new Map() }),
  );
  result.head_commit = gitState.head;

  // Resolve each distinct target once; every node then gets its own copy with its own id/note.
  const cache = new Map<string, Promise<Resolution>>();
  const resolutionOf = async (a: CodeAnchor): Promise<ResolvedAnchor> => {
    const k = `${a.path}\0${a.symbol ?? ''}\0${a.text ?? ''}`;
    if (!cache.has(k)) cache.set(k, resolveTarget(files, a));
    return toResolved(a, await cache.get(k)!);
  };
  const perNode = await Promise.all(entries.map(async (e) => Promise.all(e.anchors.map(resolutionOf))));

  // Shared nodes: same file + same symbol/text, or the same file when the anchor has neither.
  const byTarget = new Map<string, Array<{ board_id: string; node_id: string; title: string }>>();
  entries.forEach((e, i) => {
    for (const r of perNode[i]) {
      if (r.kind !== 'file') continue;
      const key = `${r.path}\0${r.symbol ?? ''}\0${r.text ?? ''}`;
      const list = byTarget.get(key) ?? [];
      if (!list.some((x) => x.board_id === e.board.board_id && x.node_id === e.node.id)) {
        list.push({ board_id: e.board.board_id, node_id: e.node.id, title: e.node.title });
      }
      byTarget.set(key, list);
    }
  });

  entries.forEach((e, i) => {
    const resolvedAnchors = perNode[i].map((r) => {
      const ra: ResolvedAnchor = { ...r };
      if (ra.kind === 'file') {
        const key = `${ra.path}\0${ra.symbol ?? ''}\0${ra.text ?? ''}`;
        const others = (byTarget.get(key) ?? []).filter((x) => !(x.board_id === e.board.board_id && x.node_id === e.node.id));
        if (others.length > 0) ra.shared_nodes = others;
      }
      return ra;
    });
    const baseline = e.node.verified_at_commit || e.board.synced_at_commit || null;
    // Blueprint nodes (explicit, or no anchors yet) are planned, never missing (CONTRACT §1.1).
    const fresh: NodeFreshness =
      e.node.planned === true || e.anchors.length === 0
        ? { state: 'planned', reason: PLANNED_REASON, baseline_commit: baseline, resolved_anchors: resolvedAnchors }
        : classify(resolvedAnchors, baseline, gitState);
    result.node_freshness[e.key] = fresh;
    if (fresh.state === 'stale') result.stale_count += 1;
    else if (fresh.state === 'missing') result.missing_count += 1;
    else if (fresh.state === 'ok') result.ok_count += 1;
  });
  return result;
}

function classify(anchors: ResolvedAnchor[], baseline: string | null, g: GitState): NodeFreshness {
  const base = { baseline_commit: baseline, resolved_anchors: anchors };
  if (anchors.length === 0) return { ...base, state: 'unverified', reason: '未设置源码锚点' };

  const missing = anchors.find((a) => !a.exists || (a.issue && MISSING_ISSUES.has(a.issue)));
  if (missing) {
    return { ...base, state: 'missing', reason: !missing.exists ? `源码路径不存在：${missing.path}` : `${missing.issue}：${missing.path}` };
  }

  const dirty = anchors.filter((a) => touches(g.dirty, a.path, a.kind === 'directory'));
  if (dirty.length > 0) return { ...base, state: 'stale', reason: '工作区未提交改动' };

  if (baseline && g.head && baseline !== g.head) {
    const changed = g.changedSince.get(baseline);
    if (changed === null || changed === undefined) {
      return { ...base, state: 'stale', reason: '基线提交在当前仓库中不可用，需要重新核对' };
    }
    const hit = anchors.filter((a) => touches(changed, a.path, a.kind === 'directory'));
    if (hit.length > 0) return { ...base, state: 'stale', reason: `基线 ${baseline.slice(0, 7)} 之后源码已改动` };
  }

  const unchecked = anchors.find((a) => a.issue === ISSUE_UNCHECKED);
  if (unchecked) return { ...base, state: 'unverified', reason: `${ISSUE_UNCHECKED}：${unchecked.path}` };

  const files = anchors.filter((a) => a.kind === 'file');
  if (files.length === 0 && !baseline) return { ...base, state: 'unverified', reason: '只有目录锚点且未记录基线' };
  if (!g.head && !files.some((a) => a.match_lines?.length)) {
    return { ...base, state: 'unverified', reason: '不是 git 仓库，无法比对基线' };
  }
  return { ...base, state: 'ok' };
}
