import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectFiles } from './files.js';
import { computeFreshness, type FreshnessResult } from './freshness.js';
import { Mutex } from './mutex.js';
import { scanColdStart } from './scanner.js';
import { createSeedBoards } from './seed.js';
import { BoardStore, REPO_ROOT, StoreError, type MutationResult } from './store.js';
import type { ColdStartDiscovery, LiveActivity, ProjectSummary, SnapshotPayload } from './types.js';
import { ActivityWatcher } from './watcher.js';

/**
 * Multi-project registry and isolation (docs/CONTRACT.md §1).
 *
 * Each registered repository has its own BoardStore, ProjectFiles root, freshness cache
 * and cold-start index. Only the active project runs an ActivityWatcher. Switching builds
 * the new context completely before swapping it in, so readers never see a mix.
 */

export const DEMO_ID = 'demo';
const DEMO_NAME = 'Glasspipe 示例 (只读)';

export class ProjectError extends StoreError {
  constructor(
    readonly status: 400 | 403 | 404,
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
    for (const e of saved.projects) {
      if (e.project_id !== DEMO_ID && existsSync(e.project_dir)) this.registry.set(e.project_id, e);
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
    this.contexts.set(this.activeCtx.id, this.activeCtx);
    await this.writeRegistry();
  }

  /** Starts the active project's watcher; call once the server is listening. */
  start(): void {
    this.activeCtx.watcher?.start();
  }

  async stop(): Promise<void> {
    if (this.freshnessTimer) clearTimeout(this.freshnessTimer);
    await Promise.allSettled([...this.contexts.values()].map((c) => Promise.all([c.watcher?.stop(), c.store.flush()])));
  }

  // ---------------------------------------------------------------------------
  // Registry
  // ---------------------------------------------------------------------------

  private register(real: string): RegistryEntry {
    for (const e of this.registry.values()) if (e.project_dir === real) return e;
    let id = slug(path.basename(real));
    if (id === DEMO_ID || this.registry.has(id)) {
      id = `${id}-${createHash('sha1').update(real).digest('hex').slice(0, 6)}`;
    }
    const entry = { project_id: id, project_dir: real };
    this.registry.set(id, entry);
    return entry;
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
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      await rename(tmp, file);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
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
    return path.join(this.stateRoot, 'projects', entry.project_id, 'boards.json');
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
      const ctx: ProjectContext = { id, name: DEMO_NAME, dir: null, isDemo: true, store, files: null, watcher: null, coldStart: null, freshness: emptyFreshness() };
      ctx.freshness = await computeFreshness(store.boardsView(), null, null);
      return ctx;
    }
    const entry = this.registry.get(id);
    if (!entry) throw new ProjectError(404, `Unknown project_id: ${id}`);
    const name = path.basename(entry.project_dir);
    const store = new BoardStore({ dataFile: this.dataFileFor(entry), projectDir: entry.project_dir, projectName: name });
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
    };
    const [coldStart, freshness] = await Promise.all([
      scanColdStart(entry.project_dir).catch(() => null),
      computeFreshness(store.boardsView(), files, entry.project_dir),
    ]);
    ctx.coldStart = coldStart;
    ctx.freshness = freshness;
    if (this.opts.watch !== false) {
      ctx.watcher = new ActivityWatcher({
        projectDir: entry.project_dir,
        projectName: () => ctx.name,
        intervalMs: this.opts.watchIntervalMs ?? 3000,
        getBoards: () => ctx.store.boardsView(),
        onChange: (activity) => void this.onWatcherChange(ctx, activity),
      });
    }
    return ctx;
  }

  private async onWatcherChange(ctx: ProjectContext, activity: LiveActivity): Promise<void> {
    if (ctx !== this.activeCtx) return;
    // Dirty files and new commits change freshness too.
    ctx.freshness = await computeFreshness(ctx.store.boardsView(), ctx.files, ctx.dir);
    if (ctx === this.activeCtx) this.events.onActivity(ctx, activity);
  }

  active(): ProjectContext {
    return this.activeCtx;
  }

  /** Throws 403 when the active project is the demo. */
  writableActive(): ProjectContext {
    if (this.activeCtx.isDemo) throw new ProjectError(403, 'Demo project is read-only');
    return this.activeCtx;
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
        // Build fresh so the switch always reflects current disk state.
        const next = await this.buildContext(id);
        const prev = this.activeCtx;
        this.activeCtx = next;
        this.contexts.set(id, next);
        await prev.watcher?.stop();
        prev.watcher = null;
        next.watcher?.start();
      }
      await this.writeRegistry();
      const snap = this.snapshot();
      this.events.onSnapshot(snap);
      return snap;
    });
  }

  /** Re-runs cold start and freshness for the active project. */
  async rescan(): Promise<{ cold_start: ColdStartDiscovery | null; freshness_summary: { head_commit: string | null; ok_count: number; stale_count: number; missing_count: number } }> {
    return this.lock.run(async () => {
      const ctx = this.activeCtx;
      if (ctx.dir) {
        ctx.coldStart = await scanColdStart(ctx.dir).catch(() => null);
      }
      ctx.freshness = await computeFreshness(ctx.store.boardsView(), ctx.files, ctx.dir);
      this.events.onSnapshot(this.snapshot());
      const f = ctx.freshness;
      return {
        cold_start: ctx.coldStart,
        freshness_summary: { head_commit: f.head_commit, ok_count: f.ok_count, stale_count: f.stale_count, missing_count: f.missing_count },
      };
    });
  }

  /** Recomputes freshness of the active project after a write. */
  async refreshFreshness(ctx: ProjectContext = this.activeCtx): Promise<FreshnessResult> {
    ctx.freshness = await computeFreshness(ctx.store.boardsView(), ctx.files, ctx.dir);
    return ctx.freshness;
  }

  /** Called after any successful write; returns the fields board_updated needs. */
  async afterMutation(ctx: ProjectContext, result: MutationResult<unknown>) {
    const freshness = await this.refreshFreshness(ctx);
    return {
      project_id: ctx.id,
      head_commit: freshness.head_commit,
      node_freshness: freshness.node_freshness,
      live_activity: ctx.watcher?.rematch(result.boards) ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------

  private summaryOf(id: string, dir: string | null, name: string, isDemo: boolean): ProjectSummary {
    const ctx = this.contexts.get(id);
    const boards = ctx ? Object.values(ctx.store.boardsView()) : [];
    return {
      project_id: id,
      project_name: name,
      project_dir: dir,
      data_file: isDemo ? null : ctx?.store.filePath ?? this.dataFileFor(this.registry.get(id)!),
      is_demo: isDemo,
      is_active: id === this.activeCtx?.id,
      board_count: boards.length,
      node_count: boards.reduce((n, b) => n + (b.nodes?.length ?? 0), 0),
      stale_count: ctx?.freshness.stale_count ?? 0,
      missing_count: ctx?.freshness.missing_count ?? 0,
    };
  }

  /** Loads stores of projects that were never activated, so their counts are real. */
  async loadSummaries(): Promise<void> {
    for (const e of this.registry.values()) {
      if (this.contexts.has(e.project_id)) continue;
      const store = new BoardStore({ dataFile: this.dataFileFor(e), projectDir: e.project_dir, projectName: path.basename(e.project_dir) });
      await store.init().catch(() => undefined);
      this.contexts.set(e.project_id, {
        id: e.project_id,
        name: path.basename(e.project_dir),
        dir: e.project_dir,
        isDemo: false,
        store,
        files: null,
        watcher: null,
        coldStart: null,
        freshness: emptyFreshness(),
      });
    }
    if (!this.contexts.has(DEMO_ID)) this.contexts.set(DEMO_ID, await this.buildContext(DEMO_ID));
  }

  projects(): ProjectSummary[] {
    const list = [...this.registry.values()].map((e) => this.summaryOf(e.project_id, e.project_dir, path.basename(e.project_dir), false));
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
    };
  }
}
