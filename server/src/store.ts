import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mutex } from './mutex.js';
import { createSeedBoard } from './seed.js';
import type { BoardsStore, PipelineBoard } from './types.js';

// server/src/store.ts and server/dist/store.js both sit two levels below the repo root.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function resolveDataFile(): string {
  const override = process.env.PIPELINE_DATA_FILE;
  return override ? path.resolve(override) : path.join(REPO_ROOT, '.pipeline', 'boards.json');
}

/** Error whose message is safe to show to the MCP caller. */
export class StoreError extends Error {}

export interface MutationResult<T> {
  board_id: string;
  board: PipelineBoard;
  boards: Record<string, PipelineBoard>;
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

  constructor(readonly filePath: string) {}

  async init(): Promise<void> {
    await this.lock.run(async () => {
      const loaded = await this.readFromDisk();
      if (loaded) {
        this.state = loaded;
        return;
      }
      const seeded: BoardsStore = { version: 1, boards: { live: createSeedBoard(new Date().toISOString()) } };
      await this.writeToDisk(seeded);
      this.state = seeded;
    });
  }

  /** Deep copy of the current state; callers may not mutate the live object. */
  snapshot(): BoardsStore {
    return structuredClone(this.state);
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
    return this.lock.run(async () => {
      const draft = structuredClone(this.state);
      const now = new Date().toISOString();
      const value = mutator(draft.boards, now);
      const board = draft.boards[boardId];
      if (!board) throw new StoreError(`Board "${boardId}" does not exist after mutation`);
      board.updated_at = now;
      await this.writeToDisk(draft);
      this.state = draft;
      return {
        board_id: boardId,
        board: structuredClone(board),
        boards: structuredClone(draft.boards),
        value,
      };
    });
  }

  /** Waits for pending writes; used during shutdown. */
  flush(): Promise<void> {
    return this.lock.idle();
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
      return { version: 1, boards: parsed.boards };
    } catch (err) {
      // Keep the unreadable file for manual recovery instead of overwriting it.
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      await rename(this.filePath, backup);
      console.warn(`[store] ${this.filePath} is invalid (${(err as Error).message}); moved to ${backup} and reseeding`);
      return null;
    }
  }

  private async writeToDisk(data: BoardsStore): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      await rename(tmp, this.filePath);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
}
