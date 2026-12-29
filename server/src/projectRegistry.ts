import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from './atomic.js';
import { Mutex } from './mutex.js';
import { isInside } from './paths.js';
import { StoreError } from './store.js';

/**
 * Registry of observed directories (docs/CONTRACT.md §7.2.1).
 *
 * `<stateRoot>/projects.json` maps project ids to canonical directories. Schema 2 stores a
 * default preference instead of a global "active" project; a schema 1 file is migrated on
 * first read (active_project_id becomes default_project_id). A file that exists but cannot
 * be parsed is never overwritten: the registry stays read-only until a person repairs it.
 *
 * Every registration is validated, persisted, and only then made visible; a failed write is
 * rolled back so no caller ever sees an id that is not on disk.
 */

export const DEMO_ID = 'demo';

export type ErrorCode =
  | 'PROJECT_REQUIRED'
  | 'INVALID_SELECTOR'
  | 'DEMO_READ_ONLY'
  | 'ACCESS_DENIED'
  | 'PROJECT_UNKNOWN'
  | 'NOT_FOUND'
  | 'PROJECT_MISMATCH'
  | 'REQUEST_REVISION_CONFLICT'
  | 'REQUEST_STATE_CONFLICT'
  | 'OWNER_CONFLICT'
  | 'RUN_FINISHED'
  | 'RUN_LIMIT'
  | 'PROJECT_OFFLINE'
  | 'DAEMON_DRAINING'
  | 'DAEMON_STARTING'
  | 'REGISTRY_CORRUPT'
  | 'GIT_FAILED'
  | 'GIT_TIMEOUT'
  | 'SENSITIVE_STAGED'
  | 'CONFLICT'
  | 'INVALID_INPUT'
  | 'METHOD_NOT_ALLOWED'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'PAYLOAD_TOO_LARGE'
  | 'INTERNAL';

/** Project selection / registration error with an HTTP status and a machine code. */
export class ProjectError extends StoreError {
  readonly code: ErrorCode;
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 500 | 503 | 504,
    message: string,
    code?: ErrorCode,
    readonly projectId?: string,
  ) {
    super(message);
    this.code = code ?? defaultCode(status);
  }
}

function defaultCode(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'INVALID_SELECTOR';
    case 403:
      return 'ACCESS_DENIED';
    case 404:
      return 'PROJECT_UNKNOWN';
    case 409:
      return 'PROJECT_MISMATCH';
    case 503:
      return 'PROJECT_OFFLINE';
    default:
      return 'INTERNAL';
  }
}

export interface RegistryEntry {
  project_id: string;
  project_dir: string;
}

interface RegistryFileV2 {
  schema: 2;
  default_project_id?: string;
  projects: RegistryEntry[];
}

/** Written next to boards.json under the state root: which directory owns that data. */
export interface StateMeta {
  project_dir: string;
  /** One-time read-only import of a legacy in-repo map (docs/CONTRACT.md §7.2.1). */
  imported_from?: { path: string; sha256: string; imported_at: string };
}

/** Longest base of a generated id; with hash and collision suffix ids stay far below MAX_ID_LENGTH. */
const MAX_SLUG = 64;
/** Longest id accepted anywhere (selector validation uses the same bound). */
export const MAX_ID_LENGTH = 200;

export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');
  return s || 'project';
}

/** True for a well-formed project id as stored in projects.json. */
export function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH && !/[\x00-\x1f\x7f/\\]/.test(id) && id.trim() === id;
}

/** realpath + directory check; ProjectError 400 when it is not an existing directory. */
export function realDir(dir: string): string {
  let real: string;
  try {
    real = realpathSync(path.resolve(dir));
  } catch {
    throw new ProjectError(400, `Project directory does not exist: ${dir}`, 'INVALID_SELECTOR');
  }
  if (!statSync(real).isDirectory()) throw new ProjectError(400, `Not a directory: ${dir}`, 'INVALID_SELECTOR');
  return real;
}

function realOrResolved(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export class ProjectRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private readonly lock = new Mutex();
  private defaultPref: string | undefined;
  private topology = 0;
  /** True when projects.json exists but could not be read: never written in that state. */
  private corrupt = false;
  private readonly stateReal: string;

  constructor(readonly stateRoot: string) {
    this.stateReal = realOrResolved(stateRoot);
  }

  get isCorrupt(): boolean {
    return this.corrupt;
  }

  get defaultProjectId(): string | undefined {
    return this.defaultPref;
  }

  private file(): string {
    return path.join(this.stateRoot, 'projects.json');
  }

  /**
   * Reads projects.json. A file that cannot be read, has an unknown schema, a malformed row,
   * a duplicate id or a duplicate directory makes the registry read-only: nothing is ever
   * written over it (docs/CONTRACT.md §7.2.1). Offline rows are valid and kept.
   */
  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      return this.markCorrupt(`cannot be read (${(err as Error).message})`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.markCorrupt('is not valid JSON');
    }
    const obj = parsed as { schema?: unknown; projects?: unknown; default_project_id?: unknown; active_project_id?: unknown } | null;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Array.isArray(obj.projects)) return this.markCorrupt('has no projects list');
    if (obj.schema !== undefined && obj.schema !== 2) return this.markCorrupt(`has an unknown schema (${JSON.stringify(obj.schema)})`);
    const ids = new Set<string>();
    const dirs = new Set<string>();
    const rows: RegistryEntry[] = [];
    for (const p of obj.projects as Array<Partial<RegistryEntry> | null>) {
      if (!p || typeof p !== 'object' || !validId(p.project_id) || p.project_id === DEMO_ID) return this.markCorrupt('has a malformed row');
      if (typeof p.project_dir !== 'string' || !path.isAbsolute(p.project_dir) || p.project_dir.includes('\0')) return this.markCorrupt('has a malformed row');
      if (ids.has(p.project_id)) return this.markCorrupt(`lists project "${p.project_id}" twice`);
      if (dirs.has(p.project_dir)) return this.markCorrupt('lists one directory under two ids');
      ids.add(p.project_id);
      dirs.add(p.project_dir);
      rows.push({ project_id: p.project_id, project_dir: p.project_dir });
    }
    for (const r of rows) this.entries.set(r.project_id, r);
    // Schema 1 -> 2: the last active project becomes the default preference, once.
    const pref = obj.schema === 2 ? obj.default_project_id : obj.active_project_id;
    if (typeof pref === 'string' && this.entries.has(pref)) this.defaultPref = pref;
  }

  private markCorrupt(why: string): void {
    this.corrupt = true;
    this.entries.clear();
    console.warn(`[projects] projects.json ${why}; the registry is read-only and the file is kept as is`);
  }

  /** Bumped on every committed registration: watchers re-check attribution when it moves. */
  get version(): number {
    return this.topology;
  }

  /** Writes a candidate registry state; the in-memory registry is only replaced by the caller after this succeeds. */
  private async persist(entries: Map<string, RegistryEntry>, defaultPref: string | undefined): Promise<void> {
    if (this.corrupt) throw new ProjectError(503, 'projects.json is damaged; repair or move it, then restart Glasspipe', 'REGISTRY_CORRUPT');
    const data: RegistryFileV2 = {
      schema: 2,
      ...(defaultPref ? { default_project_id: defaultPref } : {}),
      projects: [...entries.values()],
    };
    await writeJsonAtomic(this.file(), data);
  }

  /** Waits for queued registrations (drain barrier). */
  idle(): Promise<void> {
    return this.lock.idle();
  }

  list(): RegistryEntry[] {
    return [...this.entries.values()];
  }

  get(id: string): RegistryEntry | undefined {
    return this.entries.get(id);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  findByDir(real: string): RegistryEntry | undefined {
    for (const e of this.entries.values()) if (e.project_dir === real) return e;
    return undefined;
  }

  isOnline(e: RegistryEntry): boolean {
    try {
      return statSync(e.project_dir).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * Canonical directory for a client-supplied path (daemon rules): absolute, existing
   * directory, not the filesystem root, not the whole home directory, not the state root
   * or anything inside it.
   */
  canonicalize(dir: unknown): string {
    if (typeof dir !== 'string' || !dir.trim()) throw new ProjectError(400, '"project_dir" must be a non-empty string', 'INVALID_SELECTOR');
    if (dir.includes('\0')) throw new ProjectError(400, '"project_dir" must not contain NUL', 'INVALID_SELECTOR');
    if (!path.isAbsolute(dir)) throw new ProjectError(400, `"project_dir" must be an absolute path: ${dir}`, 'INVALID_SELECTOR');
    const real = realDir(dir);
    if (real === path.parse(real).root) throw new ProjectError(403, 'The filesystem root cannot be a project', 'ACCESS_DENIED');
    const home = realOrResolved(os.homedir());
    if (real === home) throw new ProjectError(403, 'The whole home directory cannot be a project; pick a repository inside it', 'ACCESS_DENIED');
    if (isInside(real, this.stateReal) || isInside(real, path.resolve(this.stateRoot))) {
      throw new ProjectError(403, 'The Glasspipe state directory cannot be a project', 'ACCESS_DENIED');
    }
    return real;
  }

  /**
   * Registers `real` (already canonical) as one transaction: the new entry and, with
   * `initDefault`, the first default preference are merged into a private copy, persisted,
   * and only then made visible. Concurrent calls for one directory are serialized on the
   * same mutex, so the second one sees the committed entry. With `strict` a failed write
   * leaves nothing behind (daemon); otherwise the entry stays in memory (legacy behavior).
   */
  async register(real: string, strict: boolean, opts: { initDefault?: boolean } = {}): Promise<{ entry: RegistryEntry; created: boolean }> {
    return this.lock.run(async () => {
      const existing = this.findByDir(real);
      if (existing) return { entry: existing, created: false };
      if (strict && this.corrupt) {
        throw new ProjectError(503, 'projects.json is damaged; repair or move it, then restart Glasspipe', 'REGISTRY_CORRUPT');
      }
      const entry = { project_id: this.allocateId(real), project_dir: real };
      const next = new Map(this.entries).set(entry.project_id, entry);
      const pref = opts.initDefault && !this.defaultPref ? entry.project_id : this.defaultPref;
      try {
        await this.persist(next, pref);
      } catch (err) {
        if (strict) {
          if (err instanceof ProjectError) throw err;
          throw new ProjectError(500, `Could not save the project registry: ${(err as Error).message}`, 'INTERNAL');
        }
        if (!this.corrupt) console.warn('[projects] could not save registry:', (err as Error).message);
      }
      this.entries.set(entry.project_id, entry);
      this.defaultPref = pref;
      this.topology++;
      return { entry, created: true };
    });
  }

  /** Legacy: records the startup project as the default preference when none is set. */
  async setDefault(id: string, onlyIfUnset: boolean): Promise<void> {
    await this.lock.run(async () => {
      if ((onlyIfUnset && this.defaultPref) || this.defaultPref === id) return;
      try {
        await this.persist(this.entries, id);
        this.defaultPref = id;
      } catch (err) {
        if (!this.corrupt) console.warn('[projects] could not save registry:', (err as Error).message);
        // Legacy keeps the preference for this process even when the file is not writable.
        if (!this.corrupt) this.defaultPref = id;
      }
    });
  }

  private allocateId(real: string): string {
    const base = slug(path.basename(real));
    const hashed = `${base}-${createHash('sha1').update(real).digest('hex').slice(0, 6)}`;
    const taken = (id: string) => id === DEMO_ID || this.entries.has(id) || !this.stateDirFreeFor(id, real);
    let id = base;
    if (taken(id)) id = hashed;
    for (let n = 2; taken(id); n++) id = `${hashed}-${n}`;
    return id;
  }

  // ---------------------------------------------------------------------------
  // Per-project state directory
  // ---------------------------------------------------------------------------

  stateDir(id: string): string {
    return path.join(this.stateRoot, 'projects', id);
  }

  readMeta(id: string): Partial<StateMeta> | null {
    try {
      return JSON.parse(readFileSync(path.join(this.stateDir(id), 'meta.json'), 'utf8')) as Partial<StateMeta>;
    } catch {
      return null;
    }
  }

  /** Owner recorded in <state_root>/projects/<id>/meta.json, or null when absent/unreadable. */
  stateOwner(id: string): string | null {
    const meta = this.readMeta(id);
    return typeof meta?.project_dir === 'string' ? meta.project_dir : null;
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

  async writeStateMeta(entry: RegistryEntry, extra: Partial<StateMeta> = {}): Promise<void> {
    const current = this.readMeta(entry.project_id);
    const owner = typeof current?.project_dir === 'string' ? current.project_dir : null;
    if (owner !== null && owner !== entry.project_dir) {
      throw new ProjectError(409, `State directory of "${entry.project_id}" belongs to another directory`, 'OWNER_CONFLICT', entry.project_id);
    }
    if (owner === entry.project_dir && Object.keys(extra).length === 0) return;
    const meta: StateMeta = { ...(current ?? {}), project_dir: entry.project_dir, ...extra } as StateMeta;
    await writeJsonAtomic(path.join(this.stateDir(entry.project_id), 'meta.json'), meta);
  }
}
