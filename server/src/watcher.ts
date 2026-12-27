import { isInside, normalizeRepoPath } from './paths.js';
import type { ChildProcess } from 'node:child_process';
import { parseStatusZ, runProcess, type ProcResult } from './proc.js';
import { open, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { effectiveAnchors } from './anchors.js';
import { LIVE_WINDOW_MS, SessionReader, type SessionEvent } from './sessions.js';
import type {
  DetectedAgentProcess,
  LiveActivity,
  LiveAgentEvent,
  MacroPhaseKind,
  NodeLiveActivity,
  PipelineBoard,
  RecentCommit,
} from './types.js';

/**
 * Passive activity watcher (docs/CONTRACT.md §2, V0.4).
 *
 * Polls git, the process table, Claude Code / Codex session logs and the optional agent
 * report folder to show what is happening in the target project, without any agent having to call MCP. Every signal is
 * fail-soft: a missing tool, a timeout or a non-git directory just yields an empty signal.
 * Results are runtime-only and never written to boards.json.
 */

const COMMAND_TIMEOUT_MS = 4_000;
const COMMAND_MAX_BYTES = 2 * 1024 * 1024;
const MAX_DIRTY_FILES = 2_000;
const RECENT_COMMIT_COUNT = 8;
const RECENT_WINDOW_MS = 2 * 60 * 60 * 1000;
const RECENT_MIN_COMMITS = 3;
const REPORT_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_REPORTS = 20;
const REPORTS_ROOT = '/tmp/agent-reports';
/** Glasspipe's own data folder; never report it as project activity. */
const IGNORED_PREFIXES = ['.pipeline/'];
const MAX_GLOBAL_EVENTS = 25;
const MAX_NODE_EVENTS = 8;
/** An edit/write tool call names its agent on a node for this long. */
const AGENT_EVIDENCE_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// Raw scan
// ---------------------------------------------------------------------------

/** Everything collected in one poll, before it is matched against board nodes. */
export interface ActivityScan {
  project_dir: string;
  /** realpath of project_dir, for matching absolute module paths. */
  project_real: string;
  project_name: string;
  scanned_at: string;
  active_agents: DetectedAgentProcess[];
  worktrees: LiveActivity['worktrees'];
  dirty_files: string[];
  /** Repo-relative file -> real paths of the worktrees where it is dirty. */
  dirty_locations: Map<string, Set<string>>;
  /** Repo-relative file -> last modification time (ISO), for last_active_at. */
  dirty_times: Map<string, string>;
  /** Agent pid -> real path of the worktree (or project dir) it runs in. */
  agent_roots: Map<number, string>;
  /** Real paths of secondary (non-main) worktrees. */
  secondary_roots: Set<string>;
  recent_commits: RecentCommit[];
  recent_reports: LiveActivity['recent_reports'];
  /** Tool calls from Claude Code / Codex sessions in this project, newest first. */
  session_events: SessionEvent[];
}

/** Runs a command with the watcher's timeout and output cap. Resolves null if it cannot start. */
async function run(
  cmd: string,
  args: string[],
  children: Set<ChildProcess>,
  opts: { cwd?: string; timeoutMs?: number; maxBytes?: number } = {},
): Promise<ProcResult | null> {
  const r = await runProcess(cmd, args, {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? COMMAND_TIMEOUT_MS,
    maxBytes: opts.maxBytes ?? COMMAND_MAX_BYTES,
    children,
  });
  return r.failed ? null : r;
}

async function realOrSelf(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return path.resolve(p);
  }
}

function ignored(file: string): boolean {
  return IGNORED_PREFIXES.some((p) => file.startsWith(p));
}

// --- 1. git worktrees -------------------------------------------------------

interface Worktree {
  path: string;
  real: string;
  branch: string | null;
  is_main: boolean;
}

async function listWorktrees(projectDir: string, children: Set<ChildProcess>): Promise<Worktree[]> {
  const res = await run('git', ['-C', projectDir, 'worktree', 'list', '--porcelain'], children);
  if (!res || res.code !== 0) return [];
  const out: Worktree[] = [];
  let current: { path: string; branch: string | null } | null = null;
  const flush = () => {
    if (current) out.push({ ...current, real: '', is_main: out.length === 0 });
    current = null;
  };
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length), branch: null };
    } else if (line.startsWith('branch ') && current) {
      current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    } else if (line === '' && current) {
      flush();
    }
  }
  flush();
  await Promise.all(out.map(async (w) => (w.real = await realOrSelf(w.path))));
  return out;
}

// --- 2. running agent processes ----------------------------------------------

const AGENT_NAMES: Record<string, string> = {
  claude: 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  agy: 'antigravity',
  antigravity: 'antigravity',
  aider: 'aider',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  gemini: 'gemini',
  opencode: 'opencode',
  goose: 'goose',
};
/** Package paths that identify an agent launched through an interpreter. */
const AGENT_PACKAGE_HINTS: Array<[RegExp, string]> = [
  [/\/@anthropic-ai\/claude-code\//, 'claude'],
  [/\/@openai\/codex\//, 'codex'],
  [/\/@google\/gemini-cli\//, 'gemini'],
];
const INTERPRETERS = /^(node|bun|deno|python[0-9.]*|pypy[0-9.]*)$/;
/** Electron helpers, XPC services and background daemons: never an agent session. */
const NOISE = [/--type=/, /\bHelper\b/, /\.xpc\//, /\.app\/Contents\/Frameworks\//, /\bapp-server\b/, /crashpad/i];

/** Maps a command line to a normalized agent name, or null. Exported for tests. */
export function classifyAgentCommand(args: string): string | null {
  if (NOISE.some((re) => re.test(args))) return null;
  const tokens = args.trim().split(/\s+/);
  const exe = path.basename(tokens[0] ?? '').toLowerCase();
  if (exe === 'grep' || exe === 'ps' || exe === 'lsof') return null;
  if (AGENT_NAMES[exe]) return AGENT_NAMES[exe];
  if (INTERPRETERS.test(exe)) {
    const script = tokens.slice(1).find((t) => !t.startsWith('-'));
    if (!script) return null;
    const name = path.basename(script).toLowerCase().replace(/\.(js|mjs|cjs|py)$/, '');
    if (AGENT_NAMES[name]) return AGENT_NAMES[name];
    for (const [re, agent] of AGENT_PACKAGE_HINTS) if (re.test(script)) return agent;
  }
  return null;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  agent: string;
}

async function findAgentProcesses(children: Set<ChildProcess>): Promise<ProcessRow[]> {
  // pid/ppid/args instead of comm: on macOS comm is a full path that may contain spaces,
  // which makes the column split ambiguous. ppid lets us drop wrapper/child duplicates.
  const res = await run('ps', ['-axww', '-o', 'pid=,ppid=,args='], children);
  if (!res) return [];
  const rows: ProcessRow[] = [];
  for (const line of res.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid) continue;
    const agent = classifyAgentCommand(m[3]);
    if (agent) rows.push({ pid, ppid: Number(m[2]), agent });
  }
  // `node .../bin/codex` spawns the native codex binary: report the session once.
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  return rows.filter((r) => byPid.get(r.ppid)?.agent !== r.agent);
}

async function processCwds(pids: number[], children: Set<ChildProcess>): Promise<Map<number, string>> {
  const cwds = new Map<number, string>();
  if (pids.length === 0) return cwds;
  if (process.platform === 'linux') {
    await Promise.all(
      pids.map(async (pid) => {
        try {
          cwds.set(pid, await readlink(`/proc/${pid}/cwd`));
        } catch {
          // process gone or not ours
        }
      }),
    );
    return cwds;
  }
  // lsof exits 1 when some pids have vanished; the output for the rest is still valid.
  const res = await run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')], children);
  if (!res) return cwds;
  let pid: number | null = null;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

// --- 3. git status and log ---------------------------------------------------

async function dirtyFiles(worktree: string, children: Set<ChildProcess>, prefix = '', keep?: (file: string) => boolean): Promise<{ files: string[]; count: number }> {
  const res = await run(
    'git',
    ['-C', worktree, '-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall'],
    children,
  );
  if (!res || (res.code !== 0 && !res.truncated)) return { files: [], count: 0 };
  // Porcelain paths are always relative to the repo top, whatever the -C directory.
  // Attribute first, then count and trim, so a busy nested project cannot crowd this one out.
  const files = scopeToPrefix(parseStatusZ(res.stdout), prefix).filter((f) => !ignored(f) && (!keep || keep(f)));
  return { files: files.slice(0, MAX_DIRTY_FILES), count: files.length };
}

const COMMIT_MARK = '__COMMIT__';

async function recentCommits(projectDir: string, children: Set<ChildProcess>): Promise<RecentCommit[]> {
  const res = await run(
    'git',
    [
      '-C',
      projectDir,
      '-c',
      'core.quotePath=false',
      'log',
      '-n',
      String(RECENT_COMMIT_COUNT),
      '--name-only',
      `--pretty=format:${COMMIT_MARK}%h|%ct|%s`,
    ],
    children,
  );
  if (!res || res.code !== 0) return [];
  const commits: RecentCommit[] = [];
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith(COMMIT_MARK)) {
      const body = line.slice(COMMIT_MARK.length);
      const a = body.indexOf('|');
      const b = body.indexOf('|', a + 1);
      if (a < 0 || b < 0) continue;
      commits.push({
        hash: body.slice(0, a),
        timestamp: new Date(Number(body.slice(a + 1, b)) * 1000).toISOString(),
        subject: body.slice(b + 1),
        files: [],
      });
    } else if (line.trim() && commits.length > 0) {
      commits[commits.length - 1].files.push(line.trim());
    }
  }
  return commits;
}

async function fileTimes(files: string[], root: string): Promise<Map<string, string>> {
  const times = new Map<string, string>();
  await Promise.all(
    files.map(async (f) => {
      try {
        times.set(f, (await stat(path.join(root, f))).mtime.toISOString());
      } catch {
        // deleted file: no mtime
      }
    }),
  );
  return times;
}

// --- 4. agent reports --------------------------------------------------------

async function recentReports(projectName: string, now: number): Promise<LiveActivity['recent_reports']> {
  if (!projectName || projectName.includes('/') || projectName.startsWith('.')) return [];
  const dir = path.join(REPORTS_ROOT, projectName);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.md'));
  } catch {
    return [];
  }
  const entries = await Promise.all(
    names.map(async (name) => {
      try {
        const full = path.join(dir, name);
        const st = await stat(full);
        if (!st.isFile() || now - st.mtimeMs > REPORT_WINDOW_MS) return null;
        const fh = await open(full, 'r');
        try {
          const { buffer, bytesRead } = await fh.read(Buffer.alloc(512), 0, 512, 0);
          const first = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0].replace(/^#+\s*/, '').trim();
          return { name, ...(first ? { title: first } : {}), updated_at: st.mtime.toISOString(), mtime: st.mtimeMs };
        } finally {
          await fh.close();
        }
      } catch {
        return null;
      }
    }),
  );
  return entries
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
    .slice(0, MAX_REPORTS)
    .map(({ mtime: _mtime, ...rest }) => rest);
}

/** `git rev-parse --show-prefix` of projectDir: "" at the repo top, else "sub/dir/". */
async function gitPrefix(projectDir: string, children: Set<ChildProcess>): Promise<string> {
  const res = await run('git', ['-C', projectDir, 'rev-parse', '--show-prefix'], children);
  return res && res.code === 0 ? res.stdout.trim() : '';
}

/**
 * Repo-top-relative paths narrowed to the project subdirectory and made relative to it,
 * the same convention freshness.ts uses, so anchors match in both.
 */
function scopeToPrefix(files: string[], prefix: string): string[] {
  if (!prefix) return files;
  return files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
}

/**
 * Other registered projects, for attributing signals (docs/CONTRACT.md §7.2.1): a separately
 * registered sibling worktree or nested directory owns its own dirty files, processes and
 * sessions, and report folders are only read when the project's basename is unambiguous.
 */
export interface WatchScope {
  /** Registry topology version this scope was built from. */
  version?: number;
  /** Current topology version: a scan built from an older one is discarded and redone. */
  current?: () => number;
  /** Canonical directories of every other registered project. */
  foreignRoots: string[];
  /** False when another registered project has the same basename (reports are keyed by name). */
  reportsAllowed: boolean;
}

/**
 * Decides whether an absolute path belongs to this project: among this project's roots and
 * the foreign roots that contain it, the longest (most specific, by directory segment) wins.
 */
export function makeOwnership(ownRoots: string[], foreignRoots: string[]): (abs: string) => boolean {
  const own = [...new Set(ownRoots.map((r) => path.resolve(r)))];
  const foreign = [...new Set(foreignRoots.map((r) => path.resolve(r)))].filter((f) => !own.includes(f));
  return (abs: string) => {
    const p = path.resolve(abs);
    const mine = own.filter((r) => isInside(p, r)).reduce((n, r) => Math.max(n, r.length), -1);
    if (mine < 0) return false;
    return !foreign.some((f) => f.length > mine && isInside(p, f));
  };
}

/** Collects all four signals once. Never throws. */
export async function scanProject(
  projectDir: string,
  projectName: string,
  children: Set<ChildProcess> = new Set(),
  sessions: SessionReader = new SessionReader(),
  scope: WatchScope = { foreignRoots: [], reportsAllowed: true },
): Promise<ActivityScan> {
  const now = Date.now();
  const projectReal = await realOrSelf(projectDir);
  const foreign = scope.foreignRoots;

  const [listed, procs, allCommits, reports, prefix] = await Promise.all([
    listWorktrees(projectDir, children),
    findAgentProcesses(children),
    recentCommits(projectDir, children),
    scope.reportsAllowed ? recentReports(projectName, now) : Promise.resolve([]),
    gitPrefix(projectDir, children),
  ]);
  // When the project is a subdirectory of the repo, every worktree contributes the same
  // subdirectory: its paths, processes and sessions are all scoped there.
  const sub = prefix.replace(/\/+$/, '');
  const scoped: Worktree[] = sub
    ? listed.map((w) => ({ ...w, path: path.join(w.path, sub), real: path.join(w.real, sub) }))
    : listed;
  // A linked worktree that lies inside another registered project belongs to that project;
  // unregistered linked worktrees keep aggregating into this one.
  // Ownership of a worktree uses the longest registered root that contains it: the project's
  // own directory only claims worktrees no other registered project is closer to.
  const keep = scoped.map((w) => {
    if (w.real === projectReal) return true;
    const ownLen = isInside(w.real, projectReal) ? projectReal.length : isInside(projectReal, w.real) ? w.real.length : -1;
    const foreignLen = foreign.filter((f) => isInside(w.real, f) || isInside(w.path, f) || isInside(f, w.real)).reduce((n, f) => Math.max(n, f.length), -1);
    if (foreignLen < 0) return true;
    // A registered project that IS this worktree (or sits inside it) always wins over aggregation.
    if (foreign.some((f) => f === w.real || isInside(f, w.real))) return false;
    return ownLen >= foreignLen;
  });
  const worktrees = scoped.filter((_, i) => keep[i]);
  const sources = listed.filter((_, i) => keep[i]);
  const ownRoots = [...new Set([projectDir, projectReal, ...worktrees.flatMap((w) => [w.path, w.real])].map((p) => path.resolve(p)))];
  const owns = makeOwnership(ownRoots, foreign);
  const commits = (
    sub ? allCommits.map((c) => ({ ...c, files: scopeToPrefix(c.files, prefix) })).filter((c) => c.files.length > 0) : allCommits
  )
    .map((c) => (foreign.length ? { ...c, files: c.files.filter((f) => owns(path.join(projectReal, f))) } : c))
    .filter((c) => c.files.length > 0 || !foreign.length);
  // Sessions are keyed by the directory the agent started in: match raw and real paths
  // of the project and every worktree it owns.
  const sessionEvents = await sessions.collect(ownRoots, now, foreign);

  const statuses = await Promise.all(
    worktrees.map((w) => dirtyFiles(w.path, children, prefix, foreign.length ? (f) => owns(path.join(w.real, f)) : undefined)),
  );
  const dirtyLocations = new Map<string, Set<string>>();
  const dirtyTimes = new Map<string, string>();
  await Promise.all(
    worktrees.map(async (w, i) => {
      const times = await fileTimes(statuses[i].files, w.path);
      for (const f of statuses[i].files) {
        if (!dirtyLocations.has(f)) dirtyLocations.set(f, new Set());
        dirtyLocations.get(f)!.add(w.real);
        const t = times.get(f);
        if (t && (!dirtyTimes.has(f) || t > dirtyTimes.get(f)!)) dirtyTimes.set(f, t);
      }
    }),
  );

  // Match agent cwds against the most specific root: a worktree, else the project dir.
  const roots = worktrees.length > 0 ? worktrees.map((w) => w.real) : [projectReal];
  if (!roots.some((r) => isInside(projectReal, r))) roots.push(projectReal);
  const cwds = await processCwds(
    procs.map((p) => p.pid),
    children,
  );
  const activeAgents: DetectedAgentProcess[] = [];
  const agentRoots = new Map<number, string>();
  for (const p of procs) {
    const cwd = cwds.get(p.pid);
    if (!cwd) continue;
    const root = roots.filter((r) => isInside(cwd, r)).sort((a, b) => b.length - a.length)[0];
    if (!root || (foreign.length && !owns(cwd))) continue;
    const wt = worktrees.find((w) => w.real === root);
    activeAgents.push({
      pid: p.pid,
      agent: p.agent,
      cwd,
      worktree: wt && !wt.is_main ? path.basename(sources[worktrees.indexOf(wt)].path) : null,
      branch: wt?.branch ?? null,
    });
    agentRoots.set(p.pid, root);
  }
  activeAgents.sort((a, b) => a.agent.localeCompare(b.agent) || a.pid - b.pid);

  return {
    project_dir: projectDir,
    project_real: projectReal,
    project_name: projectName,
    scanned_at: new Date(now).toISOString(),
    active_agents: activeAgents,
    worktrees: worktrees.map((w, i) => ({
      // The source worktree, even when only its project subdirectory is scanned.
      path: sources[i].path,
      branch: w.branch,
      dirty_count: statuses[i].count,
      is_main: w.is_main,
    })),
    dirty_files: [...dirtyLocations.keys()].sort(),
    dirty_locations: dirtyLocations,
    dirty_times: dirtyTimes,
    agent_roots: agentRoots,
    secondary_roots: new Set(worktrees.filter((w) => !w.is_main).map((w) => w.real)),
    recent_commits: commits,
    recent_reports: reports,
    session_events: sessionEvents,
  };
}

// ---------------------------------------------------------------------------
// Matching scan results to board nodes
// ---------------------------------------------------------------------------

type Matcher = (file: string) => boolean;

/**
 * Repo-relative form of a module_path / files_changed entry; null when unusable.
 * An absolute path inside the project is made relative; any other leading "/" means the
 * repo root ("/src/a.ts/" -> "src/a.ts").
 */
function normalizePattern(raw: string, projectRoots: string[]): string | null {
  let p = raw.trim().replace(/\\/g, '/');
  p = p.replace(/#.*$/, '').replace(/:\d+(:\d+)?$/, ''); // "file.ts#symbol", "file.ts:12"
  const root = projectRoots.find((r) => isInside(p, r));
  if (root) p = path.relative(root, p);
  p = normalizeRepoPath(p);
  if (!p || p === '.' || p === '*' || p === '**') return null; // would match the whole repo
  return p;
}

function compilePattern(p: string): Matcher {
  if (p.includes('*')) {
    const re = new RegExp(
      `^${p
        .split('**')
        .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
        .join('.*')}(/.*)?$`,
    );
    return (f) => re.test(f);
  }
  return (f) => f === p || f.startsWith(`${p}/`);
}

/**
 * Matchers for a node, from its anchors only (or module_path normalized into anchors).
 * Historical detail.files_changed is deliberately not used (docs/CONTRACT.md §5.1).
 */
function nodeMatchers(node: PipelineBoard['nodes'][number], projectRoots: string[]): Matcher[] {
  const raw = effectiveAnchors(node).map((a) => a.path);
  const seen = new Set<string>();
  const out: Matcher[] = [];
  for (const r of raw) {
    const p = normalizePattern(r, projectRoots);
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(compilePattern(p));
    }
  }
  return out;
}

/** Commits inside the recent window: the last 2 hours, and never fewer than the latest 3. */
function recentWindow(scan: ActivityScan): RecentCommit[] {
  const now = Date.parse(scan.scanned_at);
  return scan.recent_commits.filter(
    (c, i) => i < RECENT_MIN_COMMITS || now - Date.parse(c.timestamp) <= RECENT_WINDOW_MS,
  );
}

/** Session events with is_live computed against `now`. The internal command kind stays out. */
function liveEvents(scan: ActivityScan, now: number): LiveAgentEvent[] {
  return scan.session_events.map(({ kind: _kind, ...e }) => ({ ...e, is_live: now - Date.parse(e.timestamp) < LIVE_WINDOW_MS }));
}

/**
 * Matches dirty files, recently committed files and live tool-call files to every node on
 * every board. Pure and cheap (no I/O), so it can run after each MCP write.
 */
export function matchActivityToBoards(
  scan: ActivityScan,
  boards: Readonly<Record<string, PipelineBoard>>,
  events: LiveAgentEvent[] = liveEvents(scan, Date.now()),
): Record<string, NodeLiveActivity> {
  const window = recentWindow(scan);
  const recentFiles = [...new Set(window.flatMap((c) => c.files))].filter((f) => !ignored(f));
  const now = Date.parse(scan.scanned_at);
  // Only agents whose cwd is a secondary worktree can be tied to that worktree's dirty files;
  // the main checkout is shared by every session, so it proves nothing about authorship.
  const agentsBySecondaryRoot = new Map<string, Set<string>>();
  for (const a of scan.active_agents) {
    const root = scan.agent_roots.get(a.pid);
    if (!root || !scan.secondary_roots.has(root)) continue;
    if (!agentsBySecondaryRoot.has(root)) agentsBySecondaryRoot.set(root, new Set());
    agentsBySecondaryRoot.get(root)!.add(a.agent);
  }
  const isWrite = (e: LiveAgentEvent) => e.action === 'edit' || e.action === 'write';

  const projectRoots = [...new Set([scan.project_dir, scan.project_real])];
  const matches: Record<string, NodeLiveActivity> = {};
  for (const boardId of Object.keys(boards).sort()) {
    for (const node of boards[boardId].nodes) {
      const matchers = nodeMatchers(node, projectRoots);
      if (matchers.length === 0) continue;
      const hit = (f: string) => matchers.some((m) => m(f));
      const dirty = scan.dirty_files.filter(hit);
      const recent = recentFiles.filter(hit);
      const nodeEvents = events.filter((e) => e.files.some(hit)).slice(0, MAX_NODE_EVENTS);
      if (dirty.length === 0 && recent.length === 0 && nodeEvents.length === 0) continue;

      const commits = window.filter((c) => c.files.some(hit));
      // Direct evidence only (docs/CONTRACT.md §5.1): an edit/write call on these paths in the
      // last 15 minutes, or dirty files in a secondary worktree an agent is running in.
      const agents = new Set<string>(
        nodeEvents.filter((e) => isWrite(e) && now - Date.parse(e.timestamp) <= AGENT_EVIDENCE_MS).map((e) => e.agent),
      );
      for (const f of dirty) {
        for (const root of scan.dirty_locations.get(f) ?? []) {
          for (const name of agentsBySecondaryRoot.get(root) ?? []) agents.add(name);
        }
      }
      const times = [
        ...dirty.map((f) => scan.dirty_times.get(f)).filter((t): t is string => !!t),
        ...commits.map((c) => c.timestamp),
        ...nodeEvents.map((e) => e.timestamp),
      ].sort();

      matches[`${boardId}:${node.id}`] = {
        dirty_files: dirty,
        recent_files: recent,
        recent_commits: commits.map(({ hash, subject, timestamp }) => ({ hash, subject, timestamp })),
        agents: [...agents].sort(),
        last_active_at: times.length > 0 ? times[times.length - 1] : null,
        live_events: nodeEvents,
        // Reads, searches and commands never light up a module.
        is_actively_touched: dirty.length > 0 || nodeEvents.some((e) => e.is_live && isWrite(e)),
      };
    }
  }
  return matches;
}

export function buildLiveActivity(
  scan: ActivityScan,
  boards: Readonly<Record<string, PipelineBoard>>,
  now = Date.now(),
): LiveActivity {
  const events = liveEvents(scan, now);
  return {
    project_dir: scan.project_dir,
    project_name: scan.project_name,
    scanned_at: scan.scanned_at,
    active_agents: scan.active_agents,
    worktrees: scan.worktrees,
    dirty_files: scan.dirty_files,
    recent_commits: scan.recent_commits,
    recent_reports: scan.recent_reports,
    live_events: events.slice(0, MAX_GLOBAL_EVENTS),
    node_matches: matchActivityToBoards(scan, boards, events),
  };
}

/**
 * Everything except scanned_at, so unchanged polls do not trigger a broadcast. live_events
 * carry is_live, so a new tool call and an event ageing past 90 s both change it.
 */
function signature(activity: LiveActivity): string {
  const { scanned_at: _scannedAt, ...rest } = activity;
  return JSON.stringify(rest);
}

/**
 * Internal signature of the project's own working tree: HEAD plus, for each file dirty there,
 * whether it exists and its mtime and size. One stat per dirty file, no git call. Used only
 * to decide whether to notify; it is not part of LiveActivity.
 */
async function factsSignature(scan: ActivityScan): Promise<string> {
  const own = scan.dirty_files.filter((f) => scan.dirty_locations.get(f)?.has(scan.project_real));
  const files = await Promise.all(
    own.map(async (f) => {
      try {
        const st = await stat(path.join(scan.project_dir, f));
        return [f, st.mtimeMs, st.size];
      } catch {
        return [f, null, null];
      }
    }),
  );
  return JSON.stringify([scan.recent_commits[0]?.hash ?? null, files]);
}

// ---------------------------------------------------------------------------
// Poll loop
// ---------------------------------------------------------------------------

export interface WatcherOptions {
  projectDir: string;
  projectName: () => string;
  intervalMs: number;
  /** Read-only view of the current boards. */
  getBoards: () => Readonly<Record<string, PipelineBoard>>;
  /** Called when the activity changes in content (scanned_at alone does not count). */
  onChange: (activity: LiveActivity) => void;
  /** Other registered projects, re-read every poll (registrations may change). */
  scope?: () => WatchScope;
}

export class ActivityWatcher {
  private scan: ActivityScan | null = null;
  private activity: LiveActivity | null = null;
  private lastSignature = '';
  /** Internal file facts of the last notified scan (see factsSignature); never broadcast. */
  private lastFacts = '';
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private stopped = false;
  private readonly children = new Set<ChildProcess>();
  private readonly sessions = new SessionReader();

  constructor(private readonly opts: WatcherOptions) {}

  get intervalMs(): number {
    return this.opts.intervalMs;
  }

  start(): void {
    this.stopped = false;
    void this.tick();
  }

  current(): LiveActivity | null {
    return this.activity;
  }

  /**
   * Git facts of the project's own working tree from the last scan: HEAD (short hash of the
   * latest commit) and the files dirty there (not in other worktrees). Null before the first
   * scan, or when the project is not a git repository.
   */
  fileFacts(): { head: string; dirty: string[] } | null {
    const scan = this.scan;
    const head = scan?.recent_commits[0]?.hash;
    if (!scan || !head) return null;
    const dirty = scan.dirty_files.filter((f) => scan.dirty_locations.get(f)?.has(scan.project_real));
    return { head, dirty };
  }

  /**
   * Event id -> macro kind of its full shell command, from the last scan. Internal: session
   * runs use it to classify steps; it is never part of live_activity.
   */
  commandKinds(): Map<string, MacroPhaseKind> {
    const out = new Map<string, MacroPhaseKind>();
    for (const e of this.scan?.session_events ?? []) if (e.kind) out.set(e.id, e.kind);
    return out;
  }

  /**
   * Re-matches the cached scan against new boards (no git/ps calls). Used right after an
   * MCP write so board_updated carries matches for the nodes that were just changed.
   */
  rematch(boards: Readonly<Record<string, PipelineBoard>>): LiveActivity | null {
    if (!this.scan) return null;
    this.activity = buildLiveActivity(this.scan, boards);
    this.lastSignature = signature(this.activity);
    return this.activity;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const child of this.children) child.kill('SIGKILL');
    await this.inFlight?.catch(() => undefined);
  }

  /**
   * One poll at a time: the next one is scheduled only after this one finishes, aimed at
   * `intervalMs` after this one started so slow scans do not stretch the cadence.
   */
  private async tick(): Promise<void> {
    if (this.stopped) return;
    const startedAt = Date.now();
    this.inFlight = (async () => {
      try {
        let scope = this.opts.scope?.();
        let scan = await scanProject(this.opts.projectDir, this.opts.projectName(), this.children, this.sessions, scope);
        // Registrations changed during the scan: its attribution may be wrong; scan again once.
        if (scope?.current && scope.version !== undefined && scope.current() !== scope.version && !this.stopped) {
          scope = this.opts.scope?.();
          scan = await scanProject(this.opts.projectDir, this.opts.projectName(), this.children, this.sessions, scope);
          if (scope?.current && scope.version !== undefined && scope.current() !== scope.version) return;
        }
        if (this.stopped) return;
        this.scan = scan;
        const activity = buildLiveActivity(scan, this.opts.getBoards());
        this.activity = activity;
        const sig = signature(activity);
        // The public activity can look the same while a file under an anchor changed (an
        // already dirty file rewritten or deleted while another file of the same node keeps
        // last_active_at): compare this tree's file facts too, so freshness is recomputed.
        const facts = await factsSignature(scan);
        if (this.stopped) return;
        if (sig !== this.lastSignature || facts !== this.lastFacts) {
          this.lastSignature = sig;
          this.lastFacts = facts;
          this.opts.onChange(activity);
        }
      } catch (err) {
        console.warn('[watcher] scan failed:', (err as Error).message);
      }
    })();
    await this.inFlight;
    this.inFlight = null;
    if (!this.stopped) {
      const wait = Math.max(this.opts.intervalMs / 4, this.opts.intervalMs - (Date.now() - startedAt));
      this.timer = setTimeout(() => void this.tick(), wait);
      this.timer.unref();
    }
  }
}
