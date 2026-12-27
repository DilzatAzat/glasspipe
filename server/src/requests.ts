import { readFile } from 'node:fs/promises';
import { writeJsonAtomic } from './atomic.js';
import { cleanRepoPath, pathProblemMessage } from './paths.js';
import { effectiveAnchors } from './anchors.js';
import { Mutex } from './mutex.js';
import { StoreError } from './store.js';
import { AI_REQUEST_STATES, type AiRequest, type AiRequestState, type PipelineBoard } from './types.js';

/**
 * Cross-client AI request queue (docs/CONTRACT.md §1.3): changes an engineer marks on the
 * map, picked up by any MCP client with claim_request and reported back with
 * complete_request. One file per project under the state root, never inside the repo.
 *
 * Lifecycle: open -> claimed (claim_request) -> review (complete_request) -> done (person
 * confirms) or back to open ("还要再改"). Every change bumps `revision`; callers that act on a
 * request they looked at earlier pass expected_revision so a stale tab or an old report
 * cannot overwrite a newer round.
 *
 * Unfinished requests are never trimmed or hidden: lists return every open / claimed /
 * review request, and only finished history is cut.
 */

export const SNAPSHOT_REQUEST_LIMIT = 50;
const MAX_STORED = 500;
const MAX_INSTRUCTION = 4000;
const MAX_SUMMARY = 4000;
const MAX_LABEL = 200;

/** StoreError with the HTTP status the REST layer should return. */
export class RequestError extends StoreError {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    /** Machine code for clients (docs/CONTRACT.md §7.2.2); derived from status when omitted. */
    readonly code?: string,
  ) {
    super(message);
  }
}

interface RequestsFile {
  version: 1;
  next_seq: number;
  requests: AiRequest[];
}

export interface NewRequest {
  board_id: string;
  node_id: string;
  error_case_index: number | null;
  scope_label: string;
  target_message: string | null;
  instruction: string;
}

export interface RequestPatch {
  state?: AiRequestState;
  claimed_by?: string | null;
  result_summary?: string | null;
  instruction?: string;
  expected_revision?: number;
}

/** Transitions a person (REST PATCH) may make. Agents use claim / complete. */
const PATCH_TRANSITIONS: Record<AiRequestState, AiRequestState[]> = {
  open: ['open', 'done'], // edit the instruction, or close it without AI
  claimed: ['open', 'done'], // take it back from an agent, or close it
  review: ['open', 'done'], // send back ("还要再改") or confirm ("确认通过")
  done: ['open'], // reopen
};
const MAX_FILES = 200;

function text(value: unknown, field: string, max: number, required: boolean): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new RequestError(400, `"${field}" is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw new RequestError(400, `"${field}" must be a string`);
  const t = value.trim();
  if (required && !t) throw new RequestError(400, `"${field}" must not be empty`);
  if ([...t].length > max) throw new RequestError(400, `"${field}" exceeds ${max} characters`);
  return t;
}

/** Validates a POST /api/requests body. */
export function validateNewRequest(body: Record<string, unknown>): NewRequest {
  const idx = body.error_case_index;
  if (idx !== undefined && idx !== null && (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0)) {
    throw new RequestError(400, '"error_case_index" must be a non-negative integer or null');
  }
  return {
    board_id: text(body.board_id, 'board_id', MAX_LABEL, true)!,
    node_id: text(body.node_id, 'node_id', MAX_LABEL, true)!,
    error_case_index: typeof idx === 'number' ? idx : null,
    scope_label: text(body.scope_label, 'scope_label', MAX_LABEL, true)!,
    target_message: text(body.target_message, 'target_message', MAX_INSTRUCTION, false) || null,
    instruction: text(body.instruction, 'instruction', MAX_INSTRUCTION, true)!,
  };
}

/** Validates a PATCH /api/requests/:id body. */
export function validateRequestPatch(body: Record<string, unknown>): RequestPatch {
  const patch: RequestPatch = {};
  if (body.state !== undefined) {
    if (!AI_REQUEST_STATES.includes(body.state as AiRequestState)) {
      throw new RequestError(400, `"state" must be one of ${AI_REQUEST_STATES.join(', ')}`);
    }
    patch.state = body.state as AiRequestState;
  }
  if (body.claimed_by !== undefined) patch.claimed_by = text(body.claimed_by, 'claimed_by', MAX_LABEL, false) || null;
  if (body.result_summary !== undefined) patch.result_summary = text(body.result_summary, 'result_summary', MAX_SUMMARY, false) || null;
  if (body.instruction !== undefined) patch.instruction = text(body.instruction, 'instruction', MAX_INSTRUCTION, true);
  if (body.expected_revision !== undefined) {
    const v = body.expected_revision;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw new RequestError(400, '"expected_revision" must be a positive integer');
    }
    patch.expected_revision = v;
  }
  if (Object.keys(patch).filter((k) => k !== 'expected_revision').length === 0) {
    throw new RequestError(400, 'Nothing to update: pass state, claimed_by, result_summary and/or instruction');
  }
  return patch;
}

function newestFirst(list: AiRequest[]): AiRequest[] {
  return [...list].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id, 'en', { numeric: true }));
}

/** Clean list of repo-relative file paths reported by an agent. */
/**
 * `roots`: the project directory (and its real path), so absolute paths inside it become
 * relative; any other absolute path is refused.
 */
export function cleanFiles(files: unknown, roots: string[] = []): string[] | undefined {
  if (files === undefined || files === null) return undefined;
  if (!Array.isArray(files)) throw new RequestError(400, '"files_changed" must be an array of paths');
  const out = new Set<string>();
  for (const f of files) {
    if (typeof f !== 'string') throw new RequestError(400, '"files_changed" must be an array of paths');
    // Same rules as run steps: no NUL, nothing outside the project, at most 400 characters.
    const c = cleanRepoPath(f, 400, roots);
    if ('problem' in c) throw new RequestError(400, pathProblemMessage('files_changed', f, c.problem));
    if (c.path) out.add(c.path);
    if (out.size >= MAX_FILES) break;
  }
  return [...out];
}

/** Older files on disk have no revision; treat them as revision 1. */
function upgrade(r: AiRequest): AiRequest {
  if (typeof r.revision !== 'number' || r.revision < 1) r.revision = 1;
  if (r.base_commit === undefined) r.base_commit = null;
  return r;
}

function touch(r: AiRequest, now: string): AiRequest {
  r.revision += 1;
  r.updated_at = now;
  return r;
}

export class RequestStore {
  private data: RequestsFile = { version: 1, next_seq: 1, requests: [] };
  private readonly lock = new Mutex();
  private loaded = false;

  /** `file` is null for the read-only demo. */
  constructor(
    private readonly file: string | null,
    private readonly projectId: string,
  ) {}

  get readOnly(): boolean {
    return this.file === null;
  }

  async init(): Promise<void> {
    await this.lock.run(async () => {
      this.loaded = true;
      if (!this.file) return;
      try {
        const parsed = JSON.parse(await readFile(this.file, 'utf8')) as Partial<RequestsFile>;
        if (parsed.version === 1 && Array.isArray(parsed.requests)) {
          this.data = {
            version: 1,
            requests: parsed.requests.filter((r) => r && typeof r.id === 'string').map(upgrade),
            next_seq: typeof parsed.next_seq === 'number' && parsed.next_seq > 0 ? parsed.next_seq : parsed.requests.length + 1,
          };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[requests] could not read ${this.file}: ${(err as Error).message}; starting empty`);
        }
      }
    });
  }

  /**
   * Newest first. Every unfinished request (open / claimed / review) is always included;
   * finished ones fill up to `historyFloor` entries in total. With `state`, all requests
   * in that state are returned (done is cut to `historyFloor`).
   */
  list(historyFloor = SNAPSHOT_REQUEST_LIMIT, state?: AiRequestState): AiRequest[] {
    const sorted = newestFirst(state ? this.data.requests.filter((r) => r.state === state) : this.data.requests);
    const active = sorted.filter((r) => r.state !== 'done');
    const done = sorted.filter((r) => r.state === 'done').slice(0, Math.max(0, historyFloor - active.length));
    return structuredClone(newestFirst([...active, ...done]));
  }

  get(id: string): AiRequest | undefined {
    const r = this.data.requests.find((x) => x.id === id);
    return r ? structuredClone(r) : undefined;
  }

  /** `head` is the project's HEAD now; it becomes the review diff baseline. */
  async create(input: NewRequest, boards: Readonly<Record<string, PipelineBoard>>, head: string | null): Promise<AiRequest> {
    return this.write((data, now) => {
      // Make room only by dropping finished history; never lose an unfinished request.
      if (data.requests.length >= MAX_STORED) {
        const i = data.requests.findIndex((r) => r.state === 'done');
        if (i < 0) {
          throw new RequestError(409, `The queue already holds ${MAX_STORED} unfinished requests. Confirm or delete some first.`);
        }
        data.requests.splice(i, 1);
      }
      const board = boards[input.board_id];
      if (!board) throw new RequestError(404, `Board "${input.board_id}" not found`);
      const node = board.nodes.find((n) => n.id === input.node_id);
      if (!node) throw new RequestError(404, `Node "${input.node_id}" not found on board "${input.board_id}"`);
      const ec = input.error_case_index !== null ? node.error_cases?.[input.error_case_index] : undefined;
      if (input.error_case_index !== null && !ec) {
        throw new RequestError(400, `Node "${node.id}" has no error case #${input.error_case_index}`);
      }
      const anchors = effectiveAnchors(node);
      const scoped = ec?.anchor_id ? anchors.filter((a) => a.id === ec.anchor_id) : [];
      const request: AiRequest = {
        id: `REQ-${String(data.next_seq).padStart(2, '0')}`,
        project_id: this.projectId,
        board_id: board.board_id,
        board_title: board.title,
        node_id: node.id,
        node_title: node.title,
        error_case_index: input.error_case_index,
        scope_label: input.scope_label,
        target_message: input.target_message ?? ec?.message ?? null,
        instruction: input.instruction,
        anchors: scoped.length > 0 ? scoped : anchors,
        state: 'open',
        claimed_by: null,
        result_summary: null,
        base_commit: head,
        files_changed: [],
        revision: 1,
        created_at: now,
        updated_at: now,
      };
      data.next_seq += 1;
      data.requests.push(request);
      return request;
    });
  }

  async update(id: string, patch: RequestPatch): Promise<AiRequest> {
    return this.write((data, now) => {
      const r = data.requests.find((x) => x.id === id);
      if (!r) throw new RequestError(404, `Request "${id}" not found`);
      if (patch.expected_revision !== undefined && patch.expected_revision !== r.revision) {
        throw new RequestError(409, `Request ${r.id} changed (revision ${r.revision}, you had ${patch.expected_revision}). Reload and try again.`, 'REQUEST_REVISION_CONFLICT');
      }
      if (patch.state === 'claimed' || patch.state === 'review') {
        throw new RequestError(400, '"claimed" and "review" are set by agents via claim_request / complete_request');
      }
      if (patch.state !== undefined && patch.state !== r.state && !PATCH_TRANSITIONS[r.state].includes(patch.state)) {
        throw new RequestError(409, `Request ${r.id} is ${r.state}; it cannot be set to ${patch.state}.`);
      }
      if (patch.instruction !== undefined) r.instruction = patch.instruction;
      if (patch.result_summary !== undefined) r.result_summary = patch.result_summary;
      if (patch.claimed_by !== undefined) r.claimed_by = patch.claimed_by;
      if (patch.state !== undefined) {
        const reopened = patch.state === 'open' && r.state !== 'open';
        r.state = patch.state;
        // A new round: nobody holds it, and the previous report no longer applies.
        if (reopened) {
          r.claimed_by = null;
          r.result_summary = null;
          r.files_changed = [];
        }
      }
      return touch(r, now);
    });
  }

  async remove(id: string): Promise<AiRequest> {
    return this.write((data) => {
      const i = data.requests.findIndex((x) => x.id === id);
      if (i < 0) throw new RequestError(404, `Request "${id}" not found`);
      return data.requests.splice(i, 1)[0];
    });
  }

  /**
   * Atomically claims `id`, or the oldest open request. Inside the store mutex, so two
   * clients claiming at the same time never get the same request.
   */
  async claim(id: string | undefined, agent: string, head: string | null): Promise<AiRequest> {
    return this.write((data, now) => {
      let r: AiRequest | undefined;
      if (id) {
        r = data.requests.find((x) => x.id === id);
        if (!r) throw new RequestError(404, `Request "${id}" not found`);
        if (r.state !== 'open') {
          const who = r.claimed_by ? ` by ${r.claimed_by}` : '';
          throw new RequestError(409, `Request ${r.id} is already ${r.state}${who}; it cannot be claimed.`);
        }
      } else {
        r = [...data.requests]
          .filter((x) => x.state === 'open')
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id, 'en', { numeric: true }))[0];
        if (!r) throw new RequestError(404, 'No open requests. Ask the engineer to mark a change on the map first.');
      }
      r.state = 'claimed';
      r.claimed_by = agent;
      // Baseline of this round: review shows everything changed after the claim, even if the
      // agent commits and then advances node verified_at_commit with upsert_nodes.
      if (head) r.base_commit = head;
      r.result_summary = null;
      r.files_changed = [];
      return touch(r, now);
    });
  }

  /**
   * Records the AI's report and hands the request to the engineer for review. Only an
   * unfinished round (claimed, or open per contract §3) can be reported; `expectedRevision`
   * lets the reporting agent prove it still holds the round it claimed.
   */
  async complete(id: string, summary: string, files: string[] | undefined, expectedRevision?: number): Promise<AiRequest> {
    return this.write((data, now) => {
      const r = data.requests.find((x) => x.id === id);
      if (!r) throw new RequestError(404, `Request "${id}" not found`);
      if (r.state !== 'claimed' && r.state !== 'open') {
        throw new RequestError(409, `Request ${r.id} is ${r.state}; only a claimed (or open) request can be reported. Claim it again if it was sent back.`);
      }
      if (expectedRevision !== undefined && expectedRevision !== r.revision) {
        throw new RequestError(409, `Request ${r.id} changed since you claimed it (revision ${r.revision}, you had ${expectedRevision}). Claim it again.`, 'REQUEST_REVISION_CONFLICT');
      }
      r.state = 'review';
      r.result_summary = summary;
      r.files_changed = files ?? [];
      return touch(r, now);
    });
  }

  flush(): Promise<void> {
    return this.lock.idle();
  }

  /** Mutates a copy, writes it atomically, then swaps it in (same pattern as BoardStore). */
  private write<T extends AiRequest>(mutator: (data: RequestsFile, now: string) => T): Promise<AiRequest> {
    if (!this.file) return Promise.reject(new RequestError(403, 'Demo project is read-only'));
    const file = this.file;
    return this.lock.run(async () => {
      if (!this.loaded) throw new StoreError('Request store not initialized');
      const draft = structuredClone(this.data);
      const value = mutator(draft, new Date().toISOString());
      await writeJsonAtomic(file, draft);
      this.data = draft;
      return structuredClone(value);
    });
  }
}
