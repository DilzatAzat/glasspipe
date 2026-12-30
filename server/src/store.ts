import { statSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { writeJsonAtomic } from './atomic.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mutex } from './mutex.js';
import { normalizeBoards } from './anchors.js';
import type { BoardsStore, PipelineBoard } from './types.js';

// server/src/store.ts and server/dist/store.js both sit two levels below the repo root.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface StoreTarget {
  dataFile: string;
  /** Project being observed, when it can be determined from the configuration. */
  projectDir: string | null;
  /** Name derived from projectDir; null lets the stored name or file location decide. */
  projectName: string | null;
}

/**
 * Where to keep boards, in order of precedence:
 * 1. PIPELINE_DATA_FILE: that exact file.
 * 2. PIPELINE_PROJECT_DIR: <dir>/.pipeline/boards.json (the directory must exist).
 * 3. <repo_root>/.pipeline/boards.json.
 *
 * Relative paths resolve against the directory npm was invoked from (INIT_CWD), so
 * `npm run dev --prefix server` behaves like running from the caller's shell.
 */
export function resolveTarget(env: NodeJS.ProcessEnv = process.env): StoreTarget {
  const base = env.INIT_CWD || process.cwd();
  const projectDirEnv = env.PIPELINE_PROJECT_DIR ? path.resolve(base, env.PIPELINE_PROJECT_DIR) : null;
  if (projectDirEnv) assertDirectory(projectDirEnv);

  if (env.PIPELINE_DATA_FILE) {
    const dataFile = path.resolve(base, env.PIPELINE_DATA_FILE);
    const parent = path.dirname(dataFile);
    const projectDir = projectDirEnv ?? (path.basename(parent) === '.pipeline' ? path.dirname(parent) : null);
    return { dataFile, projectDir, projectName: projectDir ? path.basename(projectDir) : null };
  }
  const projectDir = projectDirEnv ?? REPO_ROOT;
  return {
    dataFile: path.join(projectDir, '.pipeline', 'boards.json'),
    projectDir,
    projectName: path.basename(projectDir),
  };
}

function assertDirectory(dir: string): void {
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    // reported below
  }
  if (!isDir) throw new Error(`PIPELINE_PROJECT_DIR is not an existing directory: ${dir}`);
}

/** Error whose message is safe to show to the MCP caller. */
export class StoreError extends Error {}

/** Write attempted on the read-only demo project. */
export class ReadOnlyError extends StoreError {
  readonly status = 403;
  readonly code = 'DEMO_READ_ONLY';
  constructor() {
    super('Demo project is read-only');
  }
}

export interface StoreOptions {
  /** Boards to start from instead of the file (demo project); also makes the store read-only. */
  memoryBoards?: Record<string, PipelineBoard>;
}

export interface MutationResult<T> {
  project_name: string;
  board_id: string;
  board: PipelineBoard;
  boards: Record<string, PipelineBoard>;
  /** Store revision this result represents; a later write or reload has a higher one. */
  revision: number;
  value: T;
}

/**
 * Boards are kept in memory and mirrored to a JSON file. All mutations go through a
 * single mutex: the mutator works on a copy, the copy is written atomically
 * (tmp file + rename), and only then does it replace the in-memory state. A failed
 * write therefore leaves both memory and disk unchanged.
 */
export class BoardStore {
  private state: BoardsStore = { version: 1, boards: {} };
  private readonly lock = new Mutex();
  private rev = 0;
  readonly filePath: string;
  readonly projectDir: string | null;
  readonly readOnly: boolean;

  constructor(
    private readonly target: StoreTarget,
    private readonly options: StoreOptions = {},
  ) {
    this.filePath = target.dataFile;
    this.projectDir = target.projectDir;
    this.readOnly = !!options.memoryBoards;
  }

  /**
   * Loads boards from the file. A missing file means an empty project (no seed data is
   * ever written into a real project); the file is created on the first write.
   */
  async init(): Promise<void> {
    await this.lock.run(async () => {
      if (this.options.memoryBoards) {
        this.state = {
          version: 1,
          project_name: this.target.projectName ?? '',
          boards: normalizeBoards(structuredClone(this.options.memoryBoards)),
        };
        return;
      }
      const loaded = await this.readFromDisk();
      const projectName =
        this.target.projectName ?? loaded?.project_name ?? path.basename(path.dirname(this.filePath));
      this.state = { version: 1, project_name: projectName, boards: normalizeBoards(loaded?.boards ?? {}) };
    });
  }

  /**
   * Re-reads the file (used when a project is activated again), serialized with writes so
   * an in-flight mutation never interleaves with the reload.
   */
  async reload(): Promise<void> {
    if (this.options.memoryBoards) return;
    await this.lock.run(async () => {
      const loaded = await this.readFromDisk();
      const projectName =
        this.target.projectName ?? loaded?.project_name ?? path.basename(path.dirname(this.filePath));
      this.state = { version: 1, project_name: projectName, boards: normalizeBoards(loaded?.boards ?? {}) };
      this.rev += 1;
    });
  }

  /** Monotonic counter, bumped by every successful mutation and reload. */
  get revision(): number {
    return this.rev;
  }

  get projectName(): string {
    return this.state.project_name ?? '';
  }

  /** Deep copy of the current state; callers may not mutate the live object. */
  snapshot(): BoardsStore {
    return structuredClone(this.state);
  }

  /** Live boards for read-only use (the watcher matches against them every poll). */
  boardsView(): Readonly<Record<string, PipelineBoard>> {
    return this.state.boards;
  }

  boardIds(): string[] {
    return Object.keys(this.state.boards);
  }

  getBoard(boardId: string): PipelineBoard | undefined {
    const board = this.state.boards[boardId];
    return board ? structuredClone(board) : undefined;
  }

  async mutate<T>(
    boardId: string,
    mutator: (boards: Record<string, PipelineBoard>, now: string) => T,
  ): Promise<MutationResult<T>> {
    if (this.readOnly) throw new ReadOnlyError();
    return this.lock.run(async () => {
      const draft = structuredClone(this.state);
      const now = new Date().toISOString();
      const value = mutator(draft.boards, now);
      const touched = draft.boards[boardId];
      if (touched) normalizeBoards({ [boardId]: touched });
      const board = draft.boards[boardId];
      if (!board) throw new StoreError(`Board "${boardId}" does not exist after mutation`);
      board.updated_at = now;
      await this.writeToDisk(draft);
      this.state = draft;
      this.rev += 1;
      return {
        project_name: this.projectName,
        board_id: boardId,
        board: structuredClone(board),
        boards: structuredClone(draft.boards),
        revision: this.rev,
        value,
      };
    });
  }

  /** A deletion has no surviving target board; unlink its callers in the same transaction. */
  async deleteBoard(boardId: string) {
    if (this.readOnly) throw new ReadOnlyError();
    return this.lock.run(async () => {
      if (!Object.hasOwn(this.state.boards, boardId)) throw new StoreError(`Board "${boardId}" not found`);
      const draft = this.snapshot();
      delete draft.boards[boardId];
      const now = new Date().toISOString();
      let cleared_links = 0;
      for (const board of Object.values(draft.boards)) {
        if (board.parent_board_id === boardId) {
          board.parent_board_id = board.parent_node_id = null;
          board.updated_at = now;
        }
        for (const node of board.nodes) {
          if (node.child_board_id !== boardId) continue;
          node.child_board_id = null;
          node.updated_at = board.updated_at = now;
          cleared_links++;
        }
      }
      await this.writeToDisk(draft);
      this.state = draft;
      this.rev += 1;
      return { board_id: boardId, revision: this.rev, cleared_links, remaining_boards: Object.keys(draft.boards).length };
    });
  }

  /** Waits for pending writes; used during shutdown. */
  flush(): Promise<void> {
    return this.lock.idle();
  }

  /**
   * Side-effect-free read of a boards file for project summaries: never renames, never
   * creates anything. Returns null when the file is missing or invalid.
   */
  static async peek(file: string): Promise<Record<string, PipelineBoard> | null> {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<BoardsStore>;
      if (parsed.version !== 1 || typeof parsed.boards !== 'object' || parsed.boards === null) return null;
      return normalizeBoards(parsed.boards as Record<string, PipelineBoard>);
    } catch {
      return null;
    }
  }

  private async readFromDisk(): Promise<BoardsStore | null> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<BoardsStore>;
      if (parsed.version !== 1 || typeof parsed.boards !== 'object' || parsed.boards === null) {
        throw new Error('unexpected shape (need { version: 1, boards: {...} })');
      }
      const projectName = typeof parsed.project_name === 'string' ? parsed.project_name : undefined;
      return { version: 1, ...(projectName ? { project_name: projectName } : {}), boards: parsed.boards };
    } catch (err) {
      // Keep the unreadable file for manual recovery instead of overwriting it.
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      await rename(this.filePath, backup);
      console.warn(`[store] ${this.filePath} is invalid (${(err as Error).message}); moved to ${backup}, starting empty`);
      return null;
    }
  }

  private async writeToDisk(data: BoardsStore): Promise<void> {
    await writeJsonAtomic(this.filePath, data);
  }
}
