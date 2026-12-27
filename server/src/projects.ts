import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { writeJsonAtomic } from './atomic.js';
import os from 'node:os';
import path from 'node:path';
import { ProjectFiles } from './files.js';
import { computeFreshness, type FreshnessResult } from './freshness.js';
import { Mutex } from './mutex.js';
import { RequestStore, SNAPSHOT_REQUEST_LIMIT } from './requests.js';
import { mergeRuns, RunStore, synthesizeSessionRuns } from './runs.js';
import { enrichRunMacro, unmappedHotFiles } from './macro.js';
import { scanColdStart } from './scanner.js';
import { createSeedBoards, createSeedRuns } from './seed.js';
import { BoardStore, REPO_ROOT, StoreError, type MutationResult } from './store.js';
import type { ColdStartDiscovery, HarnessRun, LiveActivity, PipelineBoard, ProjectSummary, SnapshotPayload } from './types.js';
import { ActivityWatcher } from './watcher.js';

/**
 * Multi-project registry and isolation (docs/CONTRACT.md §1).
 *
 * Each registered repository has its own BoardStore, ProjectFiles root, freshness cache
 * and cold-start index. Only the active project runs an ActivityWatcher. Switching builds
 * the new context completely before swapping it in, so readers never see a mix.
 *
 * A project keeps one ProjectContext (and so one BoardStore and write queue) for the life of
 * the process: A -> B -> A reuses A's store instead of opening a second writer on the file.
 * Freshness and broadcasts of a project run through `ctx.derive`, one at a time, and are
 * only published for the latest store revision, so a slow computation never overwrites
 * the result of a newer write.
 */

export const DEMO_ID = 'demo';
const DEMO_NAME = 'Glasspipe 示例 (只读)';
const MAX_DERIVE_ATTEMPTS = 4;

export class ProjectError extends StoreError {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectContext {
  id: string;
  name: string;
  dir: string | null;
  isDemo: boolean;
  store: BoardStore;
  files: ProjectFiles | null;
  watcher: ActivityWatcher | null;
  coldStart: ColdStartDiscovery | null;
  freshness: FreshnessResult;
  /** Store revision `freshness` was computed for. */
  freshRev: number;
  /** File signature (HEAD + this tree's dirty files with mtime/size) `freshness` was computed for. */
  gitSig?: string;
  /** Highest store revision already sent to clients (board_updated or snapshot). */
  publishedRev: number;
  /** Serializes freshness computation and publication for this project. */
  derive: Mutex;
  /** AI request queue of this project (read-only for the demo). */
  requests: RequestStore;
  /** Harness runs reported over REST / MCP (read-only seed runs for the demo). */
  runs: RunStore;
}

/** Board state that was published together with a freshness result. */
export interface BoardUpdate {
  board_id: string;
  board: PipelineBoard | undefined;
  boards: Record<string, PipelineBoard>;
}

interface CachedSummary {
  board_count: number;
  node_count: number;
  stale_count: number;
  missing_count: number;
}

/** Written next to boards.json under the state root: which directory owns that data. */
interface StateMeta {
  project_dir: string;
}

interface RegistryEntry {
  project_id: string;
  project_dir: string;
}

interface RegistryFile {
  active_project_id?: string;
  projects: RegistryEntry[];
}

export interface ManagerEvents {
  /** Active project changed, or was rescanned: clients need a full snapshot. */
  onSnapshot: (snapshot: SnapshotPayload) => void;
  /** Watcher reported new activity for the active project. */
  onActivity: (ctx: ProjectContext, activity: LiveActivity) => void;
  /** A write was committed and its freshness derived; payload reflects the latest revision. */
  onBoardUpdated: (event: string, ctx: ProjectContext, update: BoardUpdate) => void;
  /** The request queue of a project changed. */
  onRequestsUpdated?: (ctx: ProjectContext) => void;
  /** A reported run of a project changed. */
  onRunsUpdated?: (ctx: ProjectContext) => void;
}

export interface ManagerOptions {
  stateRoot?: string;
  initialDir?: string;
  dataFileOverride?: string;
  extraDirs?: string[];
  watch?: boolean;
  watchIntervalMs?: number;
}

function emptyFreshness(): FreshnessResult {
  return { head_commit: null, node_freshness: {}, stale_count: 0, missing_count: 0, ok_count: 0 };
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project'
  );
}

function realDir(dir: string): string {
  const real = realpathSync(path.resolve(dir));
  if (!statSync(real).isDirectory()) throw new ProjectError(400, `Not a directory: ${dir}`);
  return real;
}

export function stateRootFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.PIPELINE_STATE_DIR || path.join(os.homedir(), '.glasspipe'));
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): ManagerOptions {
  const base = env.INIT_CWD || process.cwd();
  const extra = (env.PIPELINE_EXTRA_PROJECTS ?? '')
    .split(/[:,]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => path.resolve(base, p));
  const interval = env.PIPELINE_WATCH_INTERVAL_MS ? Number(env.PIPELINE_WATCH_INTERVAL_MS) : 3000;
  if (!Number.isFinite(interval) || interval < 250) {
    throw new Error(`Invalid PIPELINE_WATCH_INTERVAL_MS: ${env.PIPELINE_WATCH_INTERVAL_MS} (min 250)`);
  }
  return {
    stateRoot: stateRootFromEnv(env),
    initialDir: env.PIPELINE_PROJECT_DIR ? path.resolve(base, env.PIPELINE_PROJECT_DIR) : REPO_ROOT,
    ...(env.PIPELINE_DATA_FILE ? { dataFileOverride: path.resolve(base, env.PIPELINE_DATA_FILE) } : {}),
    extraDirs: extra,
    watch: env.PIPELINE_WATCH !== '0',
    watchIntervalMs: Math.floor(interval),
  };
}

export class ProjectManager {
  private readonly registry = new Map<string, RegistryEntry>();
  private readonly contexts = new Map<string, ProjectContext>();
  /** Counts of registered projects that were never activated in this process (read-only). */
  private readonly summaries = new Map<string, CachedSummary>();
  private readonly lock = new Mutex();
  private activeCtx!: ProjectContext;
  private readonly stateRoot: string;
  private initialId: string | null = null;
  private freshnessTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly opts: ManagerOptions,
    private readonly events: ManagerEvents,
  ) {
    this.stateRoot = opts.stateRoot ?? stateRootFromEnv();
  }

  // ---------------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    const saved = await this.readRegistry();
    // Offline entries (directory currently not visible) keep their id reserved, so another
    // directory with the same basename can never take over their external boards.
    for (const e of saved.projects) {
      if (e.project_id !== DEMO_ID && !this.registry.has(e.project_id)) this.registry.set(e.project_id, e);
    }
    const initialDir = this.opts.initialDir ?? REPO_ROOT;
    this.initialId = this.register(realDir(initialDir)).project_id;
    for (const dir of this.opts.extraDirs ?? []) {
      try {
        this.register(realDir(dir));
      } catch {
        // contract: non-existent extra paths are ignored
      }
    }
    await this.writeRegistry();
    this.activeCtx = await this.buildContext(this.initialId);
    this.activeCtx.watcher = this.makeWatcher(this.activeCtx);
    this.contexts.set(this.activeCtx.id, this.activeCtx);
    await this.writeRegistry();
  }

  /** Starts the active project's watcher; call once the server is listening. */
  start(): void {
    this.activeCtx.watcher?.start();
  }

  async stop(): Promise<void> {
    if (this.freshnessTimer) clearTimeout(this.freshnessTimer);
    await Promise.allSettled(
      [...this.contexts.values()].map((c) => Promise.all([c.watcher?.stop(), c.store.flush(), c.requests.flush(), c.runs.flush()])),
    );
  }

  // ---------------------------------------------------------------------------
  // Registry
  // ---------------------------------------------------------------------------

  private register(real: string): RegistryEntry {
    for (const e of this.registry.values()) if (e.project_dir === real) return e;
    const base = slug(path.basename(real));
    const hashed = `${base}-${createHash('sha1').update(real).digest('hex').slice(0, 6)}`;
    const taken = (id: string) => id === DEMO_ID || this.registry.has(id) || !this.stateDirFreeFor(id, real);
    let id = base;
    if (taken(id)) id = hashed;
    for (let n = 2; taken(id); n++) id = `${hashed}-${n}`;
    const entry = { project_id: id, project_dir: real };
    this.registry.set(id, entry);
    return entry;
  }

  private stateDir(id: string): string {
    return path.join(this.stateRoot, 'projects', id);
  }

  /** Owner recorded in <state_root>/projects/<id>/meta.json, or null when absent/unreadable. */
  private stateOwner(id: string): string | null {
    try {
      const meta = JSON.parse(readFileSync(path.join(this.stateDir(id), 'meta.json'), 'utf8')) as Partial<StateMeta>;
      return typeof meta.project_dir === 'string' ? meta.project_dir : null;
    } catch {
      return null;
    }
  }

  /**
   * True when <state_root>/projects/<id> can hold `real`'s data: it does not exist yet, or
   * meta.json says it belongs to `real`. A directory without an owner record is never
   * attached to a new registration, since nothing proves whose boards it holds.
   */
  private stateDirFreeFor(id: string, real: string): boolean {
    if (!existsSync(this.stateDir(id))) return true;
    return this.stateOwner(id) === real;
  }

  private async writeStateMeta(entry: RegistryEntry): Promise<void> {
    const owner = this.stateOwner(entry.project_id);
    if (owner === entry.project_dir) return;
    if (owner !== null) {
      throw new ProjectError(409, `State directory of "${entry.project_id}" belongs to ${owner}`);
    }
    const dir = this.stateDir(entry.project_id);
    await mkdir(dir, { recursive: true });
    const meta: StateMeta = { project_dir: entry.project_dir };
    await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }

  private isOnline(e: RegistryEntry): boolean {
    return existsSync(e.project_dir);
  }

  private registryPath(): string {
    return path.join(this.stateRoot, 'projects.json');
  }

  private async readRegistry(): Promise<RegistryFile> {
    try {
      const parsed = JSON.parse(await readFile(this.registryPath(), 'utf8')) as RegistryFile;
      return { projects: Array.isArray(parsed.projects) ? parsed.projects.filter((p) => p?.project_id && p?.project_dir) : [] };
    } catch {
      return { projects: [] };
    }
  }

  private async writeRegistry(): Promise<void> {
    const data: RegistryFile = {
      ...(this.activeCtx ? { active_project_id: this.activeCtx.id } : {}),
      projects: [...this.registry.values()],
    };
    const file = this.registryPath();
    try {
      await writeJsonAtomic(file, data);
    } catch (err) {
      console.warn('[projects] could not save registry:', (err as Error).message);
    }
  }

  /**
   * Storage rule (contract §1): the explicit PIPELINE_DATA_FILE for the startup target,
   * else an existing <dir>/.pipeline/boards.json, else a file under the state root.
   * Never creates .pipeline/ inside a repository.
   */
  private dataFileFor(entry: RegistryEntry): string {
    if (entry.project_id === this.initialId && this.opts.dataFileOverride) return this.opts.dataFileOverride;
    const inRepo = path.join(entry.project_dir, '.pipeline', 'boards.json');
    if (existsSync(inRepo)) return inRepo;
    return path.join(this.stateDir(entry.project_id), 'boards.json');
  }

  private usesStateRoot(entry: RegistryEntry, dataFile: string): boolean {
    return dataFile === path.join(this.stateDir(entry.project_id), 'boards.json');
  }

  // ---------------------------------------------------------------------------
  // Contexts
  // ---------------------------------------------------------------------------

  private async buildContext(id: string): Promise<ProjectContext> {
    if (id === DEMO_ID) {
      const store = new BoardStore(
        { dataFile: '', projectDir: null, projectName: DEMO_NAME },
        { memoryBoards: createSeedBoards(new Date().toISOString()) },
      );
      await store.init();
      const ctx: ProjectContext = { id, name: DEMO_NAME, dir: null, isDemo: true, store, files: null, watcher: null, coldStart: null, freshness: emptyFreshness(), freshRev: 0, publishedRev: 0, derive: new Mutex(), requests: new RequestStore(null, DEMO_ID), runs: new RunStore(null, DEMO_ID, createSeedRuns(new Date().toISOString())) };
      await Promise.all([ctx.requests.init(), ctx.runs.init()]);
      ctx.freshness = await computeFreshness(store.boardsView(), null, null);
      ctx.freshRev = store.revision;
      return ctx;
    }
    const entry = this.registry.get(id);
    if (!entry) throw new ProjectError(404, `Unknown project_id: ${id}`);
    if (!this.isOnline(entry)) throw new ProjectError(404, `Project directory is offline: ${entry.project_dir}`);
    const name = path.basename(entry.project_dir);
    const dataFile = this.dataFileFor(entry);
    // The state dir always holds requests.json, so its owner is recorded for every real project.
    await this.writeStateMeta(entry);
    const store = new BoardStore({ dataFile, projectDir: entry.project_dir, projectName: name });
    await store.init();
    const files = new ProjectFiles(entry.project_dir);
    const ctx: ProjectContext = {
      id,
      name,
      dir: entry.project_dir,
      isDemo: false,
      store,
      files,
      watcher: null,
      coldStart: null,
      freshness: emptyFreshness(),
      freshRev: -1,
      publishedRev: 0,
      derive: new Mutex(),
      requests: new RequestStore(path.join(this.stateDir(id), 'requests.json'), id),
      runs: new RunStore(path.join(this.stateDir(id), 'runs.json'), id),
    };
    await Promise.all([ctx.requests.init(), ctx.runs.init()]);
    const [coldStart] = await Promise.all([scanColdStart(entry.project_dir).catch(() => null), this.refresh(ctx, true)]);
    ctx.coldStart = coldStart;
    return ctx;
  }

  private makeWatcher(ctx: ProjectContext): ActivityWatcher | null {
    if (this.opts.watch === false || !ctx.dir) return null;
    return new ActivityWatcher({
      projectDir: ctx.dir,
      projectName: () => ctx.name,
      intervalMs: this.opts.watchIntervalMs ?? 3000,
      getBoards: () => ctx.store.boardsView(),
      onChange: (activity) => void this.onWatcherChange(ctx, activity),
    });
  }

  private async onWatcherChange(ctx: ProjectContext, activity: LiveActivity): Promise<void> {
    if (ctx !== this.activeCtx) return;
    // Dirty files and new commits change freshness too; publish inside the derive queue so
    // this activity_updated can never overtake a newer board_updated.
    // Freshness depends on the boards (tracked by revision) and on the files in this working
    // tree. Most watcher changes are only new session events, so freshness is recomputed only
    // when the file facts moved: a dirty file was written again (mtime / size), created or
    // deleted, HEAD changed, or the boards changed since the last computation.
    await ctx.derive.run(async () => {
      const sig = await this.fileSignature(ctx);
      if (sig === null || sig !== ctx.gitSig || ctx.freshRev !== ctx.store.revision) await this.computeLatest(ctx);
      if (ctx === this.activeCtx && ctx.watcher) this.events.onActivity(ctx, activity);
    });
  }

  /**
   * Facts freshness depends on besides the boards: HEAD and, for every file dirty in this
   * project's working tree, whether it exists and its mtime and size (a second write to an
   * already dirty file changes them). From the watcher's last scan plus one stat per dirty
   * file; no git calls. Null when unknown (no scan yet, not a git repository): recompute.
   */
  private async fileSignature(ctx: ProjectContext): Promise<string | null> {
    const facts = ctx.watcher?.fileFacts();
    if (!facts || !ctx.dir) return null;
    const dir = ctx.dir;
    const files = await Promise.all(
      facts.dirty.map(async (f) => {
        try {
          const st = await stat(path.join(dir, f));
          return [f, st.mtimeMs, st.size];
        } catch {
          return [f, null, null];
        }
      }),
    );
    return JSON.stringify([facts.head, files]);
  }

  /**
   * Computes freshness until it matches the store revision it started from: a write that
   * lands during the computation makes it start over, so a stale result is never kept.
   * The file signature is taken before each attempt and stored with the result, so a forced
   * refresh (rescan, check_drift, re-activation) also replaces the watcher's last signature,
   * and a file change during the computation is seen by the next watcher poll.
   * Must run inside ctx.derive.
   */
  private async computeLatest(ctx: ProjectContext): Promise<Record<string, PipelineBoard>> {
    for (let attempt = 1; ; attempt++) {
      const rev = ctx.store.revision;
      const boards = ctx.store.snapshot().boards;
      const sig = await this.fileSignature(ctx);
      const freshness = await computeFreshness(boards, ctx.files, ctx.dir);
      // Under a steady stream of writes, keep a consistent (boards, freshness) pair for `rev`
      // after a few tries; the newer write's own commit() publishes its revision.
      if (ctx.store.revision !== rev && attempt < MAX_DERIVE_ATTEMPTS) continue;
      ctx.freshness = freshness;
      ctx.freshRev = rev;
      ctx.gitSig = sig ?? undefined;
      return boards;
    }
  }

  /**
   * Brings ctx.freshness up to the current store revision. `force` recomputes even when the
   * revision is unchanged (git state may have moved: watcher, rescan, check_drift).
   */
  async refresh(ctx: ProjectContext, force = false): Promise<FreshnessResult> {
    return ctx.derive.run(async () => {
      if (force || ctx.freshRev !== ctx.store.revision) await this.computeLatest(ctx);
      return ctx.freshness;
    });
  }

  /**
   * Publishes a committed write: freshness is derived for the latest revision, and the
   * board_updated payload carries that same revision. When a later write already published
   * a newer revision, this one has nothing left to send.
   */
  async commit(event: string, ctx: ProjectContext, result: MutationResult<unknown>): Promise<FreshnessResult> {
    return ctx.derive.run(async () => {
      if (ctx.publishedRev >= result.revision) {
        if (ctx.freshRev !== ctx.store.revision) await this.computeLatest(ctx);
        return ctx.freshness;
      }
      const boards = await this.computeLatest(ctx);
      ctx.publishedRev = ctx.freshRev;
      this.events.onBoardUpdated(event, ctx, { board_id: result.board_id, board: boards[result.board_id], boards });
      return ctx.freshness;
    });
  }

  active(): ProjectContext {
    return this.activeCtx;
  }

  /** The given (request-pinned) context, or 403 when it is the read-only demo. */
  writableContext(ctx: ProjectContext): ProjectContext {
    if (ctx.isDemo) throw new ProjectError(403, 'Demo project is read-only');
    return ctx;
  }

  /**
   * Context for an explicit project_id, independent of which project the page shows (MCP
   * calls carry it across a claim -> edit -> complete chain). Omitted means the active
   * project, for older clients. A registered project that was never opened gets its own
   * context (store, requests, freshness) without a watcher; concurrent callers share one.
   */
  async contextFor(projectId?: string | null): Promise<ProjectContext> {
    const id = projectId?.trim();
    if (!id) return this.activeCtx;
    if (id === this.activeCtx.id) return this.activeCtx;
    const existing = this.contexts.get(id);
    if (existing) return existing;
    if (id !== DEMO_ID && !this.registry.has(id)) {
      throw new ProjectError(404, `Unknown project_id: ${id}. Call get_cold_start_context to see the active project.`);
    }
    let pending = this.opening.get(id);
    if (!pending) {
      pending = this.buildContext(id)
        .then((ctx) => {
          // A concurrent activate() may have registered its own context first; keep that one.
          const winner = this.contexts.get(id) ?? ctx;
          if (winner === ctx) {
            this.contexts.set(id, ctx);
            this.summaries.delete(id);
          }
          return winner;
        })
        .finally(() => this.opening.delete(id));
      this.opening.set(id, pending);
    }
    return pending;
  }

  /** contextFor, refusing the read-only demo. */
  async writableContextFor(projectId?: string | null): Promise<ProjectContext> {
    return this.writableContext(await this.contextFor(projectId));
  }

  private readonly opening = new Map<string, Promise<ProjectContext>>();

  /** 409 when a caller-supplied project_id no longer names the pinned context. */
  assertProject(ctx: ProjectContext, projectId: string | null | undefined): void {
    if (projectId !== null && projectId !== undefined && projectId !== ctx.id) {
      throw new ProjectError(409, 'Active project changed');
    }
  }

  /** Activates a registered project id, or registers and activates a directory. */
  async activate(input: { project_id?: string; project_dir?: string }): Promise<SnapshotPayload> {
    return this.lock.run(async () => {
      let id: string;
      if (input.project_id) {
        id = input.project_id;
        if (id !== DEMO_ID && !this.registry.has(id)) throw new ProjectError(404, `Unknown project_id: ${id}`);
      } else if (input.project_dir) {
        let real: string;
        try {
          real = realDir(input.project_dir);
        } catch (err) {
          if (err instanceof ProjectError) throw err;
          throw new ProjectError(400, `Project directory does not exist: ${input.project_dir}`);
        }
        id = this.register(real).project_id;
      } else {
        throw new ProjectError(400, 'Pass project_id or project_dir');
      }
      if (id !== this.activeCtx.id) {
        const next = await this.openContext(id);
        const prev = this.activeCtx;
        this.activeCtx = next;
        this.contexts.set(id, next);
        this.summaries.delete(id);
        await prev.watcher?.stop();
        prev.watcher = null;
        next.watcher = this.makeWatcher(next);
        next.watcher?.start();
      }
      await this.writeRegistry();
      const snap = this.snapshot();
      this.activeCtx.publishedRev = this.activeCtx.store.revision;
      this.events.onSnapshot(snap);
      return snap;
    });
  }

  /**
   * The context to activate. A project opened before keeps its context and BoardStore (one
   * write queue per file); its boards are re-read from disk so the switch reflects the file.
   */
  private async openContext(id: string): Promise<ProjectContext> {
    // An MCP call may be opening this project right now; reuse it (one store per project).
    if (this.opening.has(id)) await this.opening.get(id)!.catch(() => undefined);
    const existing = this.contexts.get(id);
    if (!existing) return this.buildContext(id);
    if (existing.isDemo || !existing.dir) return existing;
    const entry = this.registry.get(id);
    if (!entry || !this.isOnline(entry)) throw new ProjectError(404, `Project directory is offline: ${existing.dir}`);
    if (this.dataFileFor(entry) !== existing.store.filePath) {
      // Storage location changed (e.g. a .pipeline/boards.json appeared): finish pending writes first.
      await Promise.all([existing.store.flush(), existing.requests.flush(), existing.runs.flush()]);
      return this.buildContext(id);
    }
    await existing.store.reload();
    const [coldStart] = await Promise.all([scanColdStart(existing.dir).catch(() => null), this.refresh(existing, true)]);
    existing.coldStart = coldStart;
    return existing;
  }

  /** Re-runs cold start and freshness for the active project. */
  async rescan(): Promise<{ cold_start: ColdStartDiscovery | null; freshness_summary: { head_commit: string | null; ok_count: number; stale_count: number; missing_count: number } }> {
    return this.lock.run(async () => {
      const ctx = this.activeCtx;
      if (ctx.dir) {
        ctx.coldStart = await scanColdStart(ctx.dir).catch(() => null);
      }
      const f = await ctx.derive.run(async () => {
        await this.computeLatest(ctx);
        ctx.publishedRev = ctx.freshRev;
        this.events.onSnapshot(this.snapshot());
        return ctx.freshness;
      });
      return {
        cold_start: ctx.coldStart,
        freshness_summary: { head_commit: f.head_commit, ok_count: f.ok_count, stale_count: f.stale_count, missing_count: f.missing_count },
      };
    });
  }


  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------

  private summaryOf(id: string, dir: string | null, name: string, isDemo: boolean): ProjectSummary {
    const ctx = this.contexts.get(id);
    const boards = ctx ? Object.values(ctx.store.boardsView()) : [];
    const cached = ctx ? null : this.summaries.get(id);
    return {
      project_id: id,
      project_name: name,
      project_dir: dir,
      data_file: isDemo ? null : ctx?.store.filePath ?? this.dataFileFor(this.registry.get(id)!),
      is_demo: isDemo,
      is_active: id === this.activeCtx?.id,
      board_count: cached ? cached.board_count : boards.length,
      node_count: cached ? cached.node_count : boards.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
      stale_count: cached ? cached.stale_count : ctx?.freshness.stale_count ?? 0,
      missing_count: cached ? cached.missing_count : ctx?.freshness.missing_count ?? 0,
    };
  }

  /**
   * Counts for projects that were never activated. Strictly read-only: the boards file is
   * parsed without the store's recovery path (no `.corrupt-*` rename, no meta.json, no
   * directories), and freshness is computed once and cached.
   */
  async loadSummaries(): Promise<void> {
    for (const e of this.registry.values()) {
      if (this.contexts.has(e.project_id) || this.summaries.has(e.project_id) || !this.isOnline(e)) continue;
      const boards = (await BoardStore.peek(this.dataFileFor(e))) ?? {};
      const list = Object.values(boards);
      const f = list.length > 0 ? await computeFreshness(boards, new ProjectFiles(e.project_dir), e.project_dir) : emptyFreshness();
      this.summaries.set(e.project_id, {
        board_count: list.length,
        node_count: list.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
        stale_count: f.stale_count,
        missing_count: f.missing_count,
      });
    }
    if (!this.contexts.has(DEMO_ID)) this.contexts.set(DEMO_ID, await this.buildContext(DEMO_ID));
  }

  /** Registered projects whose directory is reachable, plus the demo. Offline ids stay reserved. */
  projects(): ProjectSummary[] {
    const list = [...this.registry.values()]
      .filter((e) => this.isOnline(e))
      .map((e) => this.summaryOf(e.project_id, e.project_dir, path.basename(e.project_dir), false));
    list.push(this.summaryOf(DEMO_ID, null, DEMO_NAME, true));
    return list;
  }

  snapshot(): SnapshotPayload {
    const ctx = this.activeCtx;
    return {
      version: 1,
      project_id: ctx.id,
      project_name: ctx.name,
      project_dir: ctx.dir,
      is_demo: ctx.isDemo,
      head_commit: ctx.freshness.head_commit,
      projects: this.projects(),
      boards: ctx.store.snapshot().boards,
      node_freshness: ctx.freshness.node_freshness,
      cold_start: ctx.coldStart,
      live_activity: ctx.watcher?.current() ?? null,
      requests: ctx.requests.list(SNAPSHOT_REQUEST_LIMIT),
      runs: this.runsOf(ctx),
      mcp_connected: this.mcpClients.size > 0 || this.mcpSeen,
      mcp_clients: [...this.mcpClients].sort(),
    };
  }

  // ---------------------------------------------------------------------------
  // MCP presence (docs/CONTRACT.md §3.3)
  // ---------------------------------------------------------------------------

  private readonly mcpClients = new Set<string>();
  private mcpSeen = false;

  /**
   * Records an MCP client that initialized a session. Returns true when this changed
   * what clients see, so the caller can push a fresh snapshot.
   */
  noteMcpClient(name: string | undefined): boolean {
    const clean = name?.trim().slice(0, 80);
    const before = this.mcpSeen && (!clean || this.mcpClients.has(clean));
    this.mcpSeen = true;
    if (clean) this.mcpClients.add(clean);
    return !before;
  }

  /** Called after a change to ctx.requests; broadcasts only for the active project. */
  requestsChanged(ctx: ProjectContext): void {
    if (ctx === this.activeCtx) this.events.onRequestsUpdated?.(ctx);
  }

  /** Persisted runs plus runs synthesized from this project's local AI sessions, newest first. */
  runsOf(ctx: ProjectContext): HarnessRun[] {
    const session = ctx.isDemo ? [] : synthesizeSessionRuns(ctx.id, ctx.watcher?.current() ?? null, ctx.store.boardsView(), ctx.watcher?.commandKinds());
    const boards = ctx.store.boardsView();
    return mergeRuns(ctx.runs.list(), session).map((r) => enrichRunMacro(r, boards));
  }

  /** Project directory and its real path, for turning absolute reported paths into repo paths. */
  projectRoots(ctx: ProjectContext): string[] {
    if (!ctx.dir) return [];
    let real = ctx.dir;
    try {
      real = realpathSync(ctx.dir);
    } catch {
      // offline directory: the raw path only
    }
    return [...new Set([path.resolve(ctx.dir), real])];
  }

  /** Recently touched files that no anchor covers (see unmappedHotFiles). */
  unmappedHotFiles(ctx: ProjectContext): Array<{ path: string; touches: number }> {
    return ctx.isDemo ? [] : unmappedHotFiles(ctx.watcher?.current() ?? null, ctx.store.boardsView());
  }

  /** One run with its macro fields, for responses that return a single run. */
  enrichRun(ctx: ProjectContext, run: HarnessRun): HarnessRun {
    return enrichRunMacro(run, ctx.store.boardsView());
  }

  /** Called after a change to ctx.runs; broadcasts only for the active project. */
  runsChanged(ctx: ProjectContext): void {
    if (ctx === this.activeCtx) this.events.onRunsUpdated?.(ctx);
  }
}
