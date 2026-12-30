import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import { ProjectFiles } from './files.js';
import { computeFreshness, type FreshnessResult } from './freshness.js';
import { enrichRunMacro, unmappedHotFiles } from './macro.js';
import { Mutex } from './mutex.js';
import { isInside } from './paths.js';
import { DEMO_ID, MAX_ID_LENGTH, ProjectError, ProjectRegistry, realDir, type RegistryEntry } from './projectRegistry.js';
import { RequestStore, SNAPSHOT_REQUEST_LIMIT } from './requests.js';
import { mergeRuns, RunStore, synthesizeSessionRuns } from './runs.js';
import { scanColdStart } from './scanner.js';
import { createSeedBoards, createSeedRuns } from './seed.js';
import { BoardStore, REPO_ROOT, type MutationResult } from './store.js';
import type { ColdStartDiscovery, HarnessRun, IndexState, LiveActivity, PipelineBoard, ProjectSummary, SnapshotPayload } from './types.js';
import { ActivityWatcher, type WatchScope } from './watcher.js';

export { DEMO_ID, ProjectError } from './projectRegistry.js';

/**
 * Project contexts and isolation (docs/CONTRACT.md §1, §7.2).
 *
 * Each registered directory has at most one ProjectContext per process, and so one
 * BoardStore / RequestStore / RunStore writer. Freshness and broadcasts of a project run
 * through `ctx.derive`, one at a time, and are only published for the latest store
 * revision, so a slow computation never overwrites the result of a newer write.
 *
 * Two modes share this class:
 * - `legacy` (old `node dist/index.js` and its regression suites): one active project chosen
 *   at startup or via POST /api/projects/active; only it runs a watcher; calls without a
 *   project_id use it.
 * - `daemon`: no active project. Every operation names its project and acquires its context
 *   (`acquire(id, reason)`); WS subscribers and MCP sessions hold leases that keep the
 *   project's single watcher running; contexts with no leases stop polling after a grace
 *   period and are flushed and evicted after an idle timeout.
 */

const DEMO_NAME = 'Glasspipe 示例 (只读)';
const MAX_DERIVE_ATTEMPTS = 4;
const DEFAULT_WATCH_GRACE_MS = 30_000;
const DEFAULT_IDLE_EVICT_MS = 10 * 60_000;

export type ServerMode = 'legacy' | 'daemon';
export type AcquireReason = 'request' | 'ws' | 'mcp';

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
  boardRefresh?: Promise<FreshnessResult>;
  /** AI request queue of this project (read-only for the demo). */
  requests: RequestStore;
  /** Harness runs reported over REST / MCP (read-only seed runs for the demo). */
  runs: RunStore;
  /** New for every context build; with instance_id and seq it orders the project's stream. */
  streamId: string;
  /** Last published sequence number of this project's stream (initial unicast does not count). */
  seq: number;
  indexState: IndexState;
  /** Settles when the first cold-start scan and freshness computation finished. */
  indexing: Promise<void>;
  /** WS subscribers and MCP sessions holding this project (watcher leases). */
  leases: number;
  /** REST / MCP operations in flight. */
  busy: number;
  lastUsed: number;
  evicted: boolean;
  graceTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  /** MCP sessions that used this project: session key -> client name (daemon presence). */
  mcpSessions: Map<string, string>;
  /** Boards `freshness` was computed for: published state never pairs new boards with old freshness. */
  freshBoards: Record<string, PipelineBoard>;
  /** Daemon: the snapshot published together with `seq` (REST and new WS subscribers read it). */
  published: { seq: number; payload: SnapshotPayload } | null;
  /** Bumped by every cold-start scan; an older scan never overwrites a newer one. */
  scanGen: number;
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

export interface ManagerEvents {
  /** Clients of `ctx` need a full snapshot (switch, rescan, indexing finished, presence). */
  onSnapshot: (ctx: ProjectContext) => void;
  /** Watcher reported new activity for the project. */
  onActivity: (ctx: ProjectContext, activity: LiveActivity) => void;
  /** A write was committed and its freshness derived; payload reflects the latest revision. */
  onBoardUpdated: (event: string, ctx: ProjectContext, update: BoardUpdate) => void;
  /** The request queue of a project changed. */
  onRequestsUpdated?: (ctx: ProjectContext) => void;
  /** A reported run of a project changed. */
  onRunsUpdated?: (ctx: ProjectContext) => void;
  /** A context was evicted; per-context caches can be dropped. */
  onEvicted?: (ctx: ProjectContext) => void;
}

/** Project list entry carried by daemon snapshots: ids and names only, no paths or counts. */
export type SlimProject = Pick<ProjectSummary, 'project_id' | 'project_name' | 'online' | 'is_demo'>;

export interface ManagerOptions {
  mode?: ServerMode;
  stateRoot?: string;
  initialDir?: string;
  dataFileOverride?: string;
  extraDirs?: string[];
  watch?: boolean;
  watchIntervalMs?: number;
  watchGraceMs?: number;
  idleEvictMs?: number;
  instanceId?: string;
}

export interface ResolvedProject {
  project_id: string;
  project_name: string;
  project_dir: string | null;
  is_demo: boolean;
  created: boolean;
  url: string;
}

export interface Lease {
  ctx: ProjectContext;
  release: () => void;
}

function emptyFreshness(): FreshnessResult {
  return { head_commit: null, node_freshness: {}, stale_count: 0, missing_count: 0, ok_count: 0 };
}

export function stateRootFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.PIPELINE_STATE_DIR || path.join(os.homedir(), '.glasspipe'));
}

function msFromEnv(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}: ${raw}`);
  return Math.floor(n);
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env, mode: ServerMode = 'legacy'): ManagerOptions {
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
  // The daemon never registers its own install directory: only an explicit startup dir.
  const initialDir = env.PIPELINE_PROJECT_DIR ? path.resolve(base, env.PIPELINE_PROJECT_DIR) : mode === 'legacy' ? REPO_ROOT : undefined;
  return {
    mode,
    stateRoot: stateRootFromEnv(env),
    ...(initialDir ? { initialDir } : {}),
    // PIPELINE_DATA_FILE is a legacy single-project test hook; the daemon always writes under the state root.
    ...(env.PIPELINE_DATA_FILE && mode === 'legacy' ? { dataFileOverride: path.resolve(base, env.PIPELINE_DATA_FILE) } : {}),
    extraDirs: extra,
    watch: env.PIPELINE_WATCH !== '0',
    watchIntervalMs: Math.floor(interval),
    watchGraceMs: msFromEnv(env.PIPELINE_WATCH_GRACE_MS, 'PIPELINE_WATCH_GRACE_MS', DEFAULT_WATCH_GRACE_MS),
    idleEvictMs: msFromEnv(env.PIPELINE_IDLE_EVICT_MS, 'PIPELINE_IDLE_EVICT_MS', DEFAULT_IDLE_EVICT_MS),
  };
}

/** Real path of `<dir>/.pipeline/boards.json` when it is a regular file inside `dir`, else null. */
function inRepoBoards(dir: string): string | null {
  const file = path.join(dir, '.pipeline', 'boards.json');
  try {
    const real = realpathSync(file);
    if (!isInside(real, dir) || !lstatSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

export class ProjectManager {
  readonly registry: ProjectRegistry;
  readonly mode: ServerMode;
  readonly instanceId: string;
  private readonly contexts = new Map<string, ProjectContext>();
  private readonly opening = new Map<string, Promise<ProjectContext>>();
  private readonly evicting = new Map<string, Promise<void>>();
  /** Counts of registered projects that were never opened in this process (read-only). */
  private readonly summaries = new Map<string, CachedSummary>();
  /** Legacy: serializes activate / rescan of the active project. */
  private readonly lock = new Mutex();
  private activeCtx: ProjectContext | null = null;
  private initialId: string | null = null;
  private stableDefault: string | null = null;
  private stopped = false;
  private origin = 'http://127.0.0.1:3100';
  private readonly graceMs: number;
  private readonly idleMs: number;

  private opts: ManagerOptions;

  constructor(
    opts: ManagerOptions,
    private readonly events: ManagerEvents,
  ) {
    this.opts = opts;
    this.mode = opts.mode ?? 'legacy';
    // Zero repository writes in the daemon hold unconditionally: no data-file override there.
    if (this.mode === 'daemon' && opts.dataFileOverride) {
      console.warn('[projects] PIPELINE_DATA_FILE is ignored in daemon mode; maps live under the state root');
      this.opts = { ...opts, dataFileOverride: undefined };
    }
    this.registry = new ProjectRegistry(opts.stateRoot ?? stateRootFromEnv());
    this.instanceId = opts.instanceId ?? randomUUID();
    this.graceMs = opts.watchGraceMs ?? DEFAULT_WATCH_GRACE_MS;
    this.idleMs = opts.idleEvictMs ?? DEFAULT_IDLE_EVICT_MS;
  }

  get stateRoot(): string {
    return this.registry.stateRoot;
  }

  // ---------------------------------------------------------------------------
  // Startup / shutdown
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    await this.registry.load();
    const strict = this.mode === 'daemon';
    if (this.opts.initialDir) {
      const real = strict ? this.registry.canonicalize(this.opts.initialDir) : realDir(this.opts.initialDir);
      this.initialId = (await this.registry.register(real, strict)).entry.project_id;
    }
    for (const dir of this.opts.extraDirs ?? []) {
      try {
        const real = strict ? this.registry.canonicalize(dir) : realDir(dir);
        await this.registry.register(real, strict);
      } catch {
        // contract: non-existent extra paths are ignored
      }
    }
    if (this.mode === 'legacy') {
      if (!this.initialId) throw new Error('legacy mode needs a startup project directory');
      await this.registry.setDefault(this.initialId, true);
      const ctx = await this.open(this.initialId);
      ctx.watcher = this.makeWatcher(ctx);
      this.activeCtx = ctx;
    }
  }

  /** Legacy: starts the active project's watcher; call once the server is listening. */
  start(): void {
    this.activeCtx?.watcher?.start();
  }

  /**
   * Background work that writes or publishes: registrations, context builds, evictions,
   * first index scans and derive queues. Drain waits until all of them settled.
   */
  async quiesce(): Promise<void> {
    for (let round = 0; round < 50; round++) {
      const pending: Promise<unknown>[] = [this.registry.idle(), ...this.opening.values(), ...this.evicting.values()];
      for (const c of this.contexts.values()) pending.push(c.indexing, c.derive.idle());
      await Promise.allSettled(pending);
      // Settling one task can start another (an open finishing schedules its index).
      if (this.opening.size === 0 && this.evicting.size === 0 && [...this.contexts.values()].every((c) => c.indexState !== 'loading')) return;
    }
  }

  /**
   * Stops every watcher and flushes every store. Call after admission is closed and
   * in-flight operations finished. Rejects when a store could not be flushed, so the caller
   * never reports a clean drain (and keeps its lifecycle lock).
   */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.quiesce();
    const results = await Promise.allSettled(
      [...this.contexts.values()].map(async (c) => {
        if (c.graceTimer) clearTimeout(c.graceTimer);
        if (c.idleTimer) clearTimeout(c.idleTimer);
        c.graceTimer = c.idleTimer = null;
        const w = c.watcher;
        c.watcher = null;
        await w?.stop();
        await c.indexing.catch(() => undefined);
        await c.derive.idle();
        await Promise.all([c.store.flush(), c.requests.flush(), c.runs.flush()]);
      }),
    );
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) throw new Error(`${failed.length} project store(s) could not be flushed`);
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  setPublicOrigin(origin: string): void {
    this.origin = origin.replace(/\/+$/, '');
  }

  get publicOrigin(): string {
    return this.origin;
  }

  projectUrl(id: string): string {
    return `${this.origin}/?project=${encodeURIComponent(id)}`;
  }

  get loadedCount(): number {
    return this.contexts.size;
  }

  // ---------------------------------------------------------------------------
  // Selection
  // ---------------------------------------------------------------------------

  /** Registry entry of a real project id, checked online; null for the demo. */
  private requireEntry(id: string): RegistryEntry | null {
    if (id === DEMO_ID) return null;
    const entry = this.registry.get(id);
    if (!entry) {
      const hint = this.mode === 'legacy' ? ' Call get_cold_start_context to see the active project.' : ' Call resolve_project with the workspace directory first.';
      throw new ProjectError(404, `Unknown project_id: ${id}.${hint}`, 'PROJECT_UNKNOWN', id);
    }
    if (!this.registry.isOnline(entry)) {
      if (this.mode === 'legacy') throw new ProjectError(404, `Project directory is offline: ${entry.project_dir}`, 'PROJECT_OFFLINE', id);
      throw new ProjectError(503, `Project "${id}" is offline: its directory is not reachable`, 'PROJECT_OFFLINE', id);
    }
    return entry;
  }

  /** Validates a selector value from a query, body or tool argument. */
  static checkId(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_ID_LENGTH || raw.includes('\0')) {
      throw new ProjectError(400, '"project_id" must be a non-empty string', 'INVALID_SELECTOR');
    }
    return raw.trim();
  }

  /**
   * resolve({ project_id?, project_dir? }) of docs/CONTRACT.md §7.2: an id is looked up, a
   * directory is canonicalized and registered (idempotent), both together only verify the
   * existing mapping. Never changes what any other client shows.
   */
  async resolve(input: { project_id?: unknown; project_dir?: unknown }, opts: { register?: boolean; initDefault?: boolean } = {}): Promise<ResolvedProject> {
    if (this.stopped) throw new ProjectError(503, 'Glasspipe is shutting down', 'DAEMON_DRAINING');
    const hasId = input.project_id !== undefined && input.project_id !== null;
    const hasDir = input.project_dir !== undefined && input.project_dir !== null;
    if (!hasId && !hasDir) throw new ProjectError(400, 'Pass project_id or project_dir', 'PROJECT_REQUIRED');
    const register = opts.register !== false;
    let id: string;
    let created = false;
    if (hasId && hasDir) {
      id = ProjectManager.checkId(input.project_id);
      const real = this.canonical(input.project_dir);
      if (id === DEMO_ID) throw new ProjectError(409, 'The demo project has no directory', 'PROJECT_MISMATCH', id);
      const entry = this.registry.get(id);
      if (!entry) throw new ProjectError(404, `Unknown project_id: ${id}`, 'PROJECT_UNKNOWN', id);
      if (entry.project_dir !== real) throw new ProjectError(409, `project_id "${id}" does not belong to that directory`, 'PROJECT_MISMATCH', id);
    } else if (hasId) {
      id = ProjectManager.checkId(input.project_id);
      if (id !== DEMO_ID && !this.registry.has(id)) throw new ProjectError(404, `Unknown project_id: ${id}`, 'PROJECT_UNKNOWN', id);
    } else {
      const real = this.canonical(input.project_dir);
      const existing = this.registry.findByDir(real);
      if (existing) id = existing.project_id;
      else {
        if (!register) {
          throw new ProjectError(404, 'That directory is not registered yet; call resolve_project or get_cold_start_context with it first', 'PROJECT_UNKNOWN');
        }
        // Registration and the first default preference commit as one registry transaction.
        const r = await this.registry.register(real, this.mode === 'daemon', { initDefault: this.mode === 'daemon' && opts.initDefault === true });
        id = r.entry.project_id;
        created = r.created;
      }
    }
    const entry = id === DEMO_ID ? null : this.registry.get(id)!;
    if (this.mode === 'daemon' && entry && this.registry.isOnline(entry) && !this.stopped) {
      // Pre-warm: load the stores and start indexing in the background.
      void this.open(id).catch(() => undefined);
    }
    return {
      project_id: id,
      project_name: entry ? path.basename(entry.project_dir) : DEMO_NAME,
      project_dir: entry?.project_dir ?? null,
      is_demo: !entry,
      created,
      url: this.projectUrl(id),
    };
  }

  private canonical(dir: unknown): string {
    if (this.mode === 'daemon') return this.registry.canonicalize(dir);
    if (typeof dir !== 'string' || !dir) throw new ProjectError(400, '"project_dir" must be a non-empty string', 'INVALID_SELECTOR');
    return realDir(dir);
  }

  /**
   * Project used when a page or WS omits project_id (daemon), docs/CONTRACT.md §7.2.1: the
   * explicit startup directory, else the default preference, else the project this process
   * chose before (stability), else the first online project, else the demo; each only while
   * its directory is online. An explicit ?project_id= never falls back (it reports offline).
   */
  defaultProjectId(): string {
    if (this.mode === 'legacy') return this.activeCtx!.id;
    const online = (id: string | null | undefined): id is string => {
      if (!id || id === DEMO_ID) return false;
      const e = this.registry.get(id);
      return !!e && this.registry.isOnline(e);
    };
    const preferred = [this.initialId, this.registry.defaultProjectId, this.stableDefault].find(online);
    const id = preferred ?? this.registry.list().find((e) => this.registry.isOnline(e))?.project_id ?? DEMO_ID;
    this.stableDefault = id;
    return id;
  }

  /** Default project id for listings; null when the stable default is offline and unknown. */
  defaultIdOrNull(): string | null {
    return this.safeDefault();
  }

  /** Operations in flight across all loaded projects (drain waits for zero). */
  busyCount(): number {
    let n = 0;
    for (const c of this.contexts.values()) n += c.busy;
    return n;
  }

  private safeDefault(): string | null {
    try {
      return this.defaultProjectId();
    } catch {
      return this.stableDefault;
    }
  }

  /** Daemon: registry default preference as stored (what GET /api/projects reports). */
  get defaultPreference(): string | null {
    return this.registry.defaultProjectId ?? null;
  }

  // ---------------------------------------------------------------------------
  // Contexts
  // ---------------------------------------------------------------------------

  isCurrent(ctx: ProjectContext): boolean {
    return this.contexts.get(ctx.id) === ctx;
  }

  /** The loaded context of an id, without loading it. */
  loaded(id: string): ProjectContext | undefined {
    return this.contexts.get(id);
  }

  /** One context per id; concurrent callers share the build. */
  private async open(id: string): Promise<ProjectContext> {
    const ev = this.evicting.get(id);
    if (ev) await ev;
    if (this.stopped) throw new ProjectError(503, 'Glasspipe is shutting down', 'DAEMON_DRAINING', id);
    const existing = this.contexts.get(id);
    if (existing) return existing;
    let pending = this.opening.get(id);
    if (!pending) {
      pending = this.buildContext(id)
        .then((ctx) => {
          this.contexts.set(id, ctx);
          this.summaries.delete(id);
          this.scheduleIdle(ctx);
          return ctx;
        })
        .finally(() => this.opening.delete(id));
      this.opening.set(id, pending);
    }
    return pending;
  }

  private baseContext(id: string, name: string, dir: string | null, store: BoardStore, requests: RequestStore, runs: RunStore): ProjectContext {
    return {
      id,
      name,
      dir,
      isDemo: dir === null,
      store,
      files: dir ? new ProjectFiles(dir) : null,
      watcher: null,
      coldStart: null,
      freshness: emptyFreshness(),
      freshRev: -1,
      publishedRev: 0,
      derive: new Mutex(),
      requests,
      runs,
      streamId: randomUUID(),
      seq: 0,
      indexState: 'loading',
      indexing: Promise.resolve(),
      leases: 0,
      busy: 0,
      lastUsed: Date.now(),
      evicted: false,
      graceTimer: null,
      idleTimer: null,
      mcpSessions: new Map(),
      freshBoards: {},
      published: null,
      scanGen: 0,
    };
  }

  private async buildContext(id: string): Promise<ProjectContext> {
    if (this.stopped) throw new ProjectError(503, 'Glasspipe is shutting down', 'DAEMON_DRAINING', id);
    if (id === DEMO_ID) {
      const store = new BoardStore(
        { dataFile: '', projectDir: null, projectName: DEMO_NAME },
        { memoryBoards: createSeedBoards(new Date().toISOString()) },
      );
      await store.init();
      const ctx = this.baseContext(id, DEMO_NAME, null, store, new RequestStore(null, DEMO_ID), new RunStore(null, DEMO_ID, createSeedRuns(new Date().toISOString())));
      await Promise.all([ctx.requests.init(), ctx.runs.init()]);
      ctx.freshness = await computeFreshness(store.boardsView(), null, null);
      ctx.freshRev = store.revision;
      ctx.freshBoards = store.snapshot().boards;
      ctx.indexState = 'ready';
      return ctx;
    }
    const entry = this.requireEntry(id)!;
    const name = path.basename(entry.project_dir);
    // The state dir always holds requests.json, so its owner is recorded for every real project.
    await this.registry.writeStateMeta(entry);
    const dataFile = await this.prepareDataFile(entry);
    const store = new BoardStore({ dataFile, projectDir: entry.project_dir, projectName: name });
    await store.init();
    const stateDir = this.registry.stateDir(id);
    const ctx = this.baseContext(id, name, entry.project_dir, store, new RequestStore(path.join(stateDir, 'requests.json'), id), new RunStore(path.join(stateDir, 'runs.json'), id));
    await Promise.all([ctx.requests.init(), ctx.runs.init()]);
    // Until the first freshness pass the published boards are the loaded ones, with no freshness.
    ctx.freshBoards = store.snapshot().boards;
    ctx.indexing = this.index(ctx);
    if (this.mode === 'legacy') {
      await ctx.indexing;
    } else {
      // Hot path: the context is usable now; the first snapshot says index_state "loading"
      // and subscribers get a fresh snapshot once the scan is done.
      void ctx.indexing.then(() => this.publishSnapshot(ctx));
    }
    return ctx;
  }

  private async index(ctx: ProjectContext): Promise<void> {
    const gen = ++ctx.scanGen;
    let failed = false;
    const [coldStart] = await Promise.all([
      scanColdStart(ctx.dir!).catch(() => {
        failed = true;
        return null;
      }),
      this.refresh(ctx, true).catch(() => {
        failed = true;
      }),
    ]);
    // A rescan that started later already owns the result.
    if (gen !== ctx.scanGen) return;
    ctx.coldStart = coldStart;
    ctx.indexState = failed ? 'failed' : 'ready';
  }

  /** Broadcasts a full snapshot of `ctx` inside its derive queue (only while it is current). */
  async publishSnapshot(ctx: ProjectContext): Promise<void> {
    await ctx.derive.run(() => {
      if (!this.isCurrent(ctx) || this.stopped) return;
      ctx.publishedRev = Math.max(ctx.publishedRev, ctx.freshRev);
      this.events.onSnapshot(ctx);
    });
  }

  /** Waits up to `ms` for the first index of `ctx`; true when it is ready. */
  async waitIndexed(ctx: ProjectContext, ms: number): Promise<boolean> {
    if (ctx.indexState !== 'loading') return ctx.indexState === 'ready';
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([ctx.indexing, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
    return (ctx.indexState as IndexState) === 'ready';
  }

  /**
   * Boards file of a real project: PIPELINE_DATA_FILE for the startup project (legacy only), else
   * <state_root>/projects/<id>/boards.json. A legacy <dir>/.pipeline/boards.json is imported
   * once, read-only, when the external file does not exist yet; the original is never
   * modified or removed, and nothing is ever written into the repository.
   */
  private async prepareDataFile(entry: RegistryEntry): Promise<string> {
    if (entry.project_id === this.initialId && this.opts.dataFileOverride) return this.opts.dataFileOverride;
    const external = this.externalBoards(entry.project_id);
    const legacy = inRepoBoards(entry.project_dir);
    if (existsSync(external)) {
      if (legacy && !this.registry.readMeta(entry.project_id)?.imported_from) {
        console.warn(`[projects] ${entry.project_id}: using the map under the state root; the in-repo .pipeline/boards.json is ignored`);
      }
      return external;
    }
    if (!legacy) return external;
    let raw: string;
    try {
      raw = await readFile(legacy, 'utf8');
    } catch {
      return external;
    }
    let parsed: { version?: unknown; boards?: unknown } | null = null;
    try {
      parsed = JSON.parse(raw) as { version?: unknown; boards?: unknown };
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.version !== 1 || typeof parsed.boards !== 'object' || parsed.boards === null || Array.isArray(parsed.boards)) {
      console.warn(`[projects] ${entry.project_id}: in-repo .pipeline/boards.json is not a valid map; not imported (left untouched)`);
      return external;
    }
    await writeJsonAtomic(external, parsed);
    await this.registry.writeStateMeta(entry, {
      imported_from: { path: legacy, sha256: createHash('sha256').update(raw).digest('hex'), imported_at: new Date().toISOString() },
    });
    console.log(`[projects] ${entry.project_id}: imported the in-repo map once (read-only)`);
    return external;
  }

  private externalBoards(id: string): string {
    return path.join(this.registry.stateDir(id), 'boards.json');
  }

  /** File a summary of a never-opened project reads (read-only peek). */
  private peekFile(entry: RegistryEntry): string {
    if (entry.project_id === this.initialId && this.opts.dataFileOverride) return this.opts.dataFileOverride;
    const external = this.externalBoards(entry.project_id);
    if (existsSync(external)) return external;
    return inRepoBoards(entry.project_dir) ?? external;
  }

  private dataFileShown(entry: RegistryEntry): string {
    if (entry.project_id === this.initialId && this.opts.dataFileOverride) return this.opts.dataFileOverride;
    return this.externalBoards(entry.project_id);
  }

  // ---------------------------------------------------------------------------
  // Leases, watchers and eviction (daemon)
  // ---------------------------------------------------------------------------

  /**
   * Context of an explicit project id, loaded on demand. `request` counts an in-flight
   * operation (blocks eviction); `ws` / `mcp` hold a watcher lease. `release` is idempotent.
   */
  async acquire(rawId: unknown, reason: AcquireReason): Promise<Lease> {
    if (this.stopped) throw new ProjectError(503, 'Glasspipe is shutting down', 'DAEMON_DRAINING');
    const id = ProjectManager.checkId(rawId);
    let ctx: ProjectContext;
    for (;;) {
      this.requireEntry(id);
      ctx = await this.open(id);
      if (this.stopped) throw new ProjectError(503, 'Glasspipe is shutting down', 'DAEMON_DRAINING', id);
      if (!ctx.evicted) break;
    }
    return this.lease(ctx, reason);
  }

  /** A lease on an already loaded context (MCP sessions keep one per project they used). */
  lease(c: ProjectContext, reason: AcquireReason): Lease {
    c.lastUsed = Date.now();
    if (c.idleTimer) {
      clearTimeout(c.idleTimer);
      c.idleTimer = null;
    }
    if (reason === 'request') c.busy++;
    else this.addLease(c);
    let done = false;
    return {
      ctx: c,
      release: () => {
        if (done) return;
        done = true;
        c.lastUsed = Date.now();
        if (reason === 'request') c.busy = Math.max(0, c.busy - 1);
        else c.leases = Math.max(0, c.leases - 1);
        this.afterRelease(c);
      },
    };
  }

  private addLease(ctx: ProjectContext): void {
    ctx.leases++;
    if (ctx.graceTimer) {
      clearTimeout(ctx.graceTimer);
      ctx.graceTimer = null;
    }
    if (this.mode === 'daemon' && !ctx.watcher) {
      ctx.watcher = this.makeWatcher(ctx);
      ctx.watcher?.start();
    }
  }

  private afterRelease(ctx: ProjectContext): void {
    if (this.mode !== 'daemon' || this.stopped) return;
    if (ctx.leases === 0 && ctx.watcher && !ctx.graceTimer) {
      ctx.graceTimer = setTimeout(() => void this.stopIdleWatcher(ctx), this.graceMs);
      ctx.graceTimer.unref();
    }
    this.scheduleIdle(ctx);
  }

  private async stopIdleWatcher(ctx: ProjectContext): Promise<void> {
    ctx.graceTimer = null;
    if (ctx.leases > 0 || !ctx.watcher) return;
    const w = ctx.watcher;
    ctx.watcher = null;
    await w.stop();
    this.scheduleIdle(ctx);
  }

  private scheduleIdle(ctx: ProjectContext): void {
    if (this.mode !== 'daemon' || this.stopped || ctx.evicted) return;
    if (ctx.leases > 0 || ctx.busy > 0) return;
    if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
    ctx.idleTimer = setTimeout(() => this.tryEvict(ctx), this.idleMs);
    ctx.idleTimer.unref();
  }

  /** Flushes and drops an idle context. A new acquire waits for the flush (never two stores). */
  private tryEvict(ctx: ProjectContext): void {
    ctx.idleTimer = null;
    if (this.stopped || ctx.evicted || !this.isCurrent(ctx)) return;
    if (ctx.leases > 0) return;
    if (ctx.busy > 0 || ctx.watcher || ctx.graceTimer) {
      this.scheduleIdle(ctx);
      return;
    }
    ctx.evicted = true;
    this.contexts.delete(ctx.id);
    // Keep the listing accurate after the context is gone.
    const list = Object.values(ctx.store.boardsView());
    this.summaries.set(ctx.id, {
      board_count: list.length,
      node_count: list.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
      stale_count: ctx.freshness.stale_count,
      missing_count: ctx.freshness.missing_count,
    });
    const done = (async () => {
      await ctx.indexing.catch(() => undefined);
      await ctx.derive.idle();
      await Promise.all([ctx.store.flush(), ctx.requests.flush(), ctx.runs.flush()]);
    })()
      .catch((err) => console.warn(`[projects] flush of ${ctx.id} failed:`, (err as Error).message))
      .finally(() => {
        this.evicting.delete(ctx.id);
        this.events.onEvicted?.(ctx);
      });
    this.evicting.set(ctx.id, done);
  }

  /** Lease / watcher state of a project, for tests and status. */
  watchState(id: string): { loaded: boolean; leases: number; busy: number; watching: boolean; index_state: IndexState | null } {
    const ctx = this.contexts.get(id);
    return { loaded: !!ctx, leases: ctx?.leases ?? 0, busy: ctx?.busy ?? 0, watching: !!ctx?.watcher, index_state: ctx?.indexState ?? null };
  }

  /** Loaded projects with their lease / watcher state (ids and counts only, no paths). */
  watchSummary(): Record<string, { leases: number; busy: number; watching: boolean; index_state: IndexState }> {
    const out: Record<string, { leases: number; busy: number; watching: boolean; index_state: IndexState }> = {};
    for (const [id, c] of this.contexts) out[id] = { leases: c.leases, busy: c.busy, watching: !!c.watcher, index_state: c.indexState };
    return out;
  }

  private watchScope(ctx: ProjectContext): WatchScope {
    const others = this.registry.list().filter((e) => e.project_id !== ctx.id);
    return {
      version: this.registry.version,
      current: () => this.registry.version,
      foreignRoots: others.map((e) => e.project_dir),
      // Report folders are keyed by basename: only use them when the name is unambiguous.
      reportsAllowed: !others.some((e) => path.basename(e.project_dir) === ctx.name),
    };
  }

  private makeWatcher(ctx: ProjectContext): ActivityWatcher | null {
    if (this.opts.watch === false || !ctx.dir) return null;
    const watcher: ActivityWatcher = new ActivityWatcher({
      projectDir: ctx.dir,
      projectName: () => ctx.name,
      intervalMs: this.opts.watchIntervalMs ?? 3000,
      getBoards: () => ctx.store.boardsView(),
      scope: () => this.watchScope(ctx),
      onChange: (activity) => void this.onWatcherChange(ctx, watcher, activity),
    });
    return watcher;
  }

  private async onWatcherChange(ctx: ProjectContext, watcher: ActivityWatcher, activity: LiveActivity): Promise<void> {
    if (ctx.watcher !== watcher) return;
    // Dirty files and new commits change freshness too; publish inside the derive queue so
    // this activity_updated can never overtake a newer board_updated.
    // Freshness depends on the boards (tracked by revision) and on the files in this working
    // tree. Most watcher changes are only new session events, so freshness is recomputed only
    // when the file facts moved: a dirty file was written again (mtime / size), created or
    // deleted, HEAD changed, or the boards changed since the last computation.
    await ctx.derive.run(async () => {
      const sig = await this.fileSignature(ctx);
      if (sig === null || sig !== ctx.gitSig || ctx.freshRev !== ctx.store.revision) await this.computeLatest(ctx);
      if (ctx.watcher === watcher && (this.mode === 'legacy' || this.isCurrent(ctx))) this.events.onActivity(ctx, activity);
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

  // ---------------------------------------------------------------------------
  // Freshness and publication
  // ---------------------------------------------------------------------------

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
      ctx.freshBoards = boards;
      ctx.gitSig = sig ?? undefined;
      return boards;
    }
  }

  /** Only concurrent refresh=1 reads share work. A later read or explicit MCP check
   * must still see edits even if the board revision has not changed. */
  refreshBoards(ctx: ProjectContext): Promise<FreshnessResult> {
    return ctx.boardRefresh ??= this.refresh(ctx, true).finally(() => {
      ctx.boardRefresh = undefined;
    });
  }

  /**
   * Brings ctx.freshness up to the current store revision. `force` recomputes even when the
   * revision is unchanged (git state may have moved: watcher, rescan, check_drift).
   */
  async refresh(ctx: ProjectContext, force = false): Promise<FreshnessResult> {
    return ctx.derive.run(async () => {
      if (force || ctx.freshRev !== ctx.store.revision) await this.computeLatest(ctx);
      // A forced read can beat the watcher. Publish changed freshness with a new
      // watermark, without marking a queued board mutation as already broadcast.
      const published = ctx.published?.payload;
      if (force && published && this.isCurrent(ctx) && !this.stopped &&
          (published.head_commit !== ctx.freshness.head_commit ||
           JSON.stringify(published.node_freshness) !== JSON.stringify(ctx.freshness.node_freshness))) {
        this.events.onSnapshot(ctx);
      }
      return ctx.freshness;
    });
  }

  /**
   * Publishes a committed write: freshness is derived for the latest revision, and the
   * board_updated payload carries that same revision. When a later write already published
   * a newer revision, this one has nothing left to send.
   */
  async commit(event: string, ctx: ProjectContext, result: Pick<MutationResult<unknown>, 'board_id' | 'revision'>): Promise<FreshnessResult> {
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

  /** The given (request-pinned) context, or 403 when it is the read-only demo. */
  writableContext(ctx: ProjectContext): ProjectContext {
    if (ctx.isDemo) throw new ProjectError(403, 'Demo project is read-only', 'DEMO_READ_ONLY', ctx.id);
    return ctx;
  }

  // ---------------------------------------------------------------------------
  // Legacy single-active adapter (docs/CONTRACT.md §7.5): only reachable in legacy mode
  // ---------------------------------------------------------------------------

  /** Legacy: the active project. */
  active(): ProjectContext {
    if (this.mode !== 'legacy' || !this.activeCtx) throw new ProjectError(400, 'Pass project_id', 'PROJECT_REQUIRED');
    return this.activeCtx;
  }

  /**
   * Legacy: context for an explicit project_id, independent of which project the page shows
   * (MCP calls carry it across a claim -> edit -> complete chain). Omitted means the active
   * project. A registered project that was never opened gets its own context without a
   * watcher; concurrent callers share one.
   */
  async contextFor(projectId?: string | null): Promise<ProjectContext> {
    const id = projectId?.trim();
    if (!id) return this.active();
    if (this.activeCtx && id === this.activeCtx.id) return this.activeCtx;
    this.requireEntry(id);
    return this.open(id);
  }

  /** contextFor, refusing the read-only demo. */
  async writableContextFor(projectId?: string | null): Promise<ProjectContext> {
    return this.writableContext(await this.contextFor(projectId));
  }

  /** Legacy: 409 when a caller-supplied project_id no longer names the pinned context. */
  assertProject(ctx: ProjectContext, projectId: string | null | undefined): void {
    if (projectId !== null && projectId !== undefined && projectId !== ctx.id) {
      throw new ProjectError(409, 'Active project changed', 'PROJECT_MISMATCH', ctx.id);
    }
  }

  /** Legacy: activates a registered project id, or registers and activates a directory. */
  async activate(input: { project_id?: string; project_dir?: string }): Promise<SnapshotPayload> {
    return this.lock.run(async () => {
      let id: string;
      if (input.project_id) {
        id = input.project_id;
        if (id !== DEMO_ID && !this.registry.has(id)) throw new ProjectError(404, `Unknown project_id: ${id}`, 'PROJECT_UNKNOWN', id);
      } else if (input.project_dir) {
        id = (await this.registry.register(realDir(input.project_dir), false)).entry.project_id;
      } else {
        throw new ProjectError(400, 'Pass project_id or project_dir', 'PROJECT_REQUIRED');
      }
      const prev = this.active();
      if (id !== prev.id) {
        const next = await this.reopen(id);
        this.activeCtx = next;
        await prev.watcher?.stop();
        prev.watcher = null;
        next.watcher = this.makeWatcher(next);
        next.watcher?.start();
      }
      const ctx = this.active();
      ctx.publishedRev = ctx.store.revision;
      this.events.onSnapshot(ctx);
      return this.snapshot(ctx);
    });
  }

  /**
   * Legacy: the context to activate. A project opened before keeps its context and
   * BoardStore (one write queue per file); its boards are re-read from disk so the switch
   * reflects the file.
   */
  private async reopen(id: string): Promise<ProjectContext> {
    const pending = this.opening.get(id);
    if (pending) await pending.catch(() => undefined);
    const existing = this.contexts.get(id);
    if (!existing) {
      this.requireEntry(id);
      return this.open(id);
    }
    if (existing.isDemo || !existing.dir) return existing;
    this.requireEntry(id);
    await existing.store.reload();
    const [coldStart] = await Promise.all([scanColdStart(existing.dir).catch(() => null), this.refresh(existing, true)]);
    existing.coldStart = coldStart;
    existing.indexState = 'ready';
    return existing;
  }

  /** Re-runs cold start and freshness for `ctx` (legacy: the active project) and broadcasts. */
  async rescan(target?: ProjectContext): Promise<{
    project_id: string;
    seq: number;
    cold_start: ColdStartDiscovery | null;
    freshness_summary: { head_commit: string | null; ok_count: number; stale_count: number; missing_count: number };
  }> {
    const run = async () => {
      const ctx = target ?? this.active();
      if (ctx.dir) {
        const gen = ++ctx.scanGen;
        let failed = false;
        const scanned = await scanColdStart(ctx.dir).catch(() => {
          failed = true;
          return null;
        });
        if (gen === ctx.scanGen) {
          ctx.coldStart = scanned;
          ctx.indexState = failed ? 'failed' : 'ready';
        }
      }
      let seq = ctx.seq;
      const f = await ctx.derive.run(async () => {
        await this.computeLatest(ctx);
        ctx.publishedRev = ctx.freshRev;
        if (this.mode === 'legacy' || this.isCurrent(ctx)) this.events.onSnapshot(ctx);
        // The watermark of the snapshot this rescan published (another publish may follow).
        seq = ctx.seq;
        return ctx.freshness;
      });
      return {
        project_id: ctx.id,
        seq,
        cold_start: ctx.coldStart,
        freshness_summary: { head_commit: f.head_commit, ok_count: f.ok_count, stale_count: f.stale_count, missing_count: f.missing_count },
      };
    };
    return this.mode === 'legacy' ? this.lock.run(run) : run();
  }

  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------

  private summaryOf(id: string, entry: RegistryEntry | null, isActive: boolean, online: boolean): ProjectSummary {
    const ctx = this.contexts.get(id);
    const boards = ctx ? Object.values(ctx.store.boardsView()) : [];
    const cached = ctx ? null : this.summaries.get(id);
    return {
      project_id: id,
      project_name: entry ? path.basename(entry.project_dir) : DEMO_NAME,
      project_dir: entry?.project_dir ?? null,
      data_file: entry ? ctx?.store.filePath ?? this.dataFileShown(entry) : null,
      is_demo: !entry,
      is_active: isActive,
      online,
      board_count: cached ? cached.board_count : boards.length,
      node_count: cached ? cached.node_count : boards.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
      stale_count: cached ? cached.stale_count : ctx?.freshness.stale_count ?? 0,
      missing_count: cached ? cached.missing_count : ctx?.freshness.missing_count ?? 0,
    };
  }

  /**
   * Counts for projects that were never opened. Strictly read-only: the boards file is
   * parsed without the store's recovery path (no `.corrupt-*` rename, no meta.json, no
   * directories, no import), and freshness is computed once and cached.
   */
  async loadSummaries(): Promise<void> {
    for (const e of this.registry.list()) {
      if (this.stopped) return;
      if (this.contexts.has(e.project_id) || this.summaries.has(e.project_id) || !this.registry.isOnline(e)) continue;
      const boards = (await BoardStore.peek(this.peekFile(e))) ?? {};
      const list = Object.values(boards);
      const f = list.length > 0 ? await computeFreshness(boards, new ProjectFiles(e.project_dir), e.project_dir) : emptyFreshness();
      this.summaries.set(e.project_id, {
        board_count: list.length,
        node_count: list.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
        stale_count: f.stale_count,
        missing_count: f.missing_count,
      });
    }
    if (this.mode === 'legacy' && !this.contexts.has(DEMO_ID)) await this.open(DEMO_ID);
  }

  /**
   * Legacy: registered projects whose directory is reachable, plus the demo (offline ids stay
   * reserved). Daemon: every registered project with `online`, plus the demo.
   */
  projects(): ProjectSummary[] {
    if (this.mode === 'legacy') {
      const activeId = this.activeCtx?.id;
      const list = this.registry
        .list()
        .filter((e) => this.registry.isOnline(e))
        .map((e) => this.summaryOf(e.project_id, e, e.project_id === activeId, true));
      list.push(this.summaryOf(DEMO_ID, null, activeId === DEMO_ID, true));
      return list;
    }
    const def = this.safeDefault();
    const list = this.registry.list().map((e) => this.summaryOf(e.project_id, e, e.project_id === def, this.registry.isOnline(e)));
    list.push(this.summaryOf(DEMO_ID, null, def === DEMO_ID, true));
    return list;
  }

  /** Daemon snapshots: ids, names and online flags only (selectors read GET /api/projects). */
  slimProjects(): SlimProject[] {
    return [
      ...this.registry.list().map((e) => ({ project_id: e.project_id, project_name: path.basename(e.project_dir), online: this.registry.isOnline(e), is_demo: false })),
      { project_id: DEMO_ID, project_name: DEMO_NAME, online: true, is_demo: true },
    ];
  }

  /**
   * Daemon: the snapshot published with the current `seq`. It is rebuilt only when something
   * is published (wsHub calls publishedSnapshot(ctx, true) as it bumps seq), so REST readers
   * and new subscribers always get a state that matches its watermark.
   */
  publishedSnapshot(ctx: ProjectContext, rebuild = false): SnapshotPayload {
    if (this.mode === 'legacy') return this.snapshot(ctx);
    if (rebuild || !ctx.published || ctx.published.seq !== ctx.seq) {
      ctx.published = { seq: ctx.seq, payload: this.snapshot(ctx) };
    }
    return ctx.published.payload;
  }

  /** Full state of one project (legacy: the active one when omitted). */
  snapshot(target?: ProjectContext): SnapshotPayload {
    const ctx = target ?? this.active();
    const mcp = this.mcpPresence(ctx);
    const daemon = this.mode === 'daemon';
    return {
      version: 1,
      project_id: ctx.id,
      project_name: ctx.name,
      project_dir: ctx.dir,
      is_demo: ctx.isDemo,
      head_commit: ctx.freshness.head_commit,
      projects: daemon ? (this.slimProjects() as ProjectSummary[]) : this.projects(),
      // Daemon: the boards freshness was computed for (never newer boards with older freshness).
      boards: daemon ? ctx.freshBoards : ctx.store.snapshot().boards,
      node_freshness: ctx.freshness.node_freshness,
      cold_start: ctx.coldStart,
      live_activity: ctx.watcher?.current() ?? null,
      requests: ctx.requests.list(SNAPSHOT_REQUEST_LIMIT),
      runs: this.runsOf(ctx),
      mcp_connected: mcp.connected,
      mcp_clients: mcp.clients,
      instance_id: this.instanceId,
      stream_id: ctx.streamId,
      seq: ctx.seq,
      index_state: ctx.indexState,
    };
  }

  // ---------------------------------------------------------------------------
  // MCP presence (docs/CONTRACT.md §3.3, §7.2.4)
  // ---------------------------------------------------------------------------

  /** Legacy: client names seen by this process, across projects. */
  private readonly mcpClients = new Set<string>();
  private mcpSeen = false;

  private mcpPresence(ctx: ProjectContext): { connected: boolean; clients: string[] } {
    if (this.mode === 'legacy') return { connected: this.mcpClients.size > 0 || this.mcpSeen, clients: [...this.mcpClients].sort() };
    const names = [...new Set([...ctx.mcpSessions.values()].filter(Boolean))].sort();
    return { connected: ctx.mcpSessions.size > 0, clients: names };
  }

  /**
   * Legacy: records an MCP client that initialized a session. Returns true when this changed
   * what clients see, so the caller can push a fresh snapshot.
   */
  noteMcpClient(name: string | undefined): boolean {
    const clean = name?.trim().slice(0, 80);
    const before = this.mcpSeen && (!clean || this.mcpClients.has(clean));
    this.mcpSeen = true;
    if (clean) this.mcpClients.add(clean);
    return !before;
  }

  /** Daemon: an MCP session started using `ctx`. Publishes a snapshot when presence changed. */
  mcpAttach(ctx: ProjectContext, sessionKey: string, clientName: string | undefined): void {
    const clean = clientName?.trim().slice(0, 80) ?? '';
    const before = JSON.stringify(this.mcpPresence(ctx));
    ctx.mcpSessions.set(sessionKey, clean);
    if (JSON.stringify(this.mcpPresence(ctx)) !== before) void this.publishSnapshot(ctx);
  }

  /** Daemon: an MCP session that used `ctx` ended. */
  async mcpDetach(ctx: ProjectContext, sessionKey: string): Promise<void> {
    if (!ctx.mcpSessions.delete(sessionKey)) return;
    await this.publishSnapshot(ctx);
  }

  // ---------------------------------------------------------------------------
  // Requests, runs, helpers
  // ---------------------------------------------------------------------------

  /** Called after a change to ctx.requests. */
  requestsChanged(ctx: ProjectContext): void {
    this.events.onRequestsUpdated?.(ctx);
  }

  /** Called after a change to ctx.runs. */
  runsChanged(ctx: ProjectContext): void {
    this.events.onRunsUpdated?.(ctx);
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
}
