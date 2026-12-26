import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
 * confirms) or back to open ("还要再改").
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
}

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
  if (Object.keys(patch).length === 0) {
    throw new RequestError(400, 'Nothing to update: pass state, claimed_by, result_summary and/or instruction');
  }
  return patch;
}

function newestFirst(list: AiRequest[]): AiRequest[] {
  return [...list].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id, 'en', { numeric: true }));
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
            requests: parsed.requests.filter((r) => r && typeof r.id === 'string'),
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

  /** Newest first. */
  list(limit = SNAPSHOT_REQUEST_LIMIT, state?: AiRequestState): AiRequest[] {
    const all = state ? this.data.requests.filter((r) => r.state === state) : this.data.requests;
    return structuredClone(newestFirst(all).slice(0, limit));
  }

  get(id: string): AiRequest | undefined {
    const r = this.data.requests.find((x) => x.id === id);
    return r ? structuredClone(r) : undefined;
  }

  async create(input: NewRequest, boards: Readonly<Record<string, PipelineBoard>>): Promise<AiRequest> {
    return this.write((data, now) => {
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
        created_at: now,
        updated_at: now,
      };
      data.next_seq += 1;
      data.requests.push(request);
      // Keep the file bounded: drop the oldest finished requests first.
      while (data.requests.length > MAX_STORED) {
        const i = data.requests.findIndex((r) => r.state === 'done');
        data.requests.splice(i >= 0 ? i : 0, 1);
      }
      return request;
    });
  }

  async update(id: string, patch: RequestPatch): Promise<AiRequest> {
    return this.write((data, now) => {
      const r = data.requests.find((x) => x.id === id);
      if (!r) throw new RequestError(404, `Request "${id}" not found`);
      if (patch.instruction !== undefined) r.instruction = patch.instruction;
      if (patch.result_summary !== undefined) r.result_summary = patch.result_summary;
      if (patch.claimed_by !== undefined) r.claimed_by = patch.claimed_by;
      if (patch.state !== undefined) {
        r.state = patch.state;
        // Sent back for another round: nobody holds it until the next claim.
        if (patch.state === 'open' && patch.claimed_by === undefined) r.claimed_by = null;
      }
      r.updated_at = now;
      return r;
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
  async claim(id: string | undefined, agent: string): Promise<AiRequest> {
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
      r.updated_at = now;
      return r;
    });
  }

  /** Records the AI's report and hands the request to the engineer for review. */
  async complete(id: string, summary: string): Promise<AiRequest> {
    return this.write((data, now) => {
      const r = data.requests.find((x) => x.id === id);
      if (!r) throw new RequestError(404, `Request "${id}" not found`);
      if (r.state === 'done') throw new RequestError(409, `Request ${r.id} is already done.`);
      r.state = 'review';
      r.result_summary = summary;
      r.updated_at = now;
      return r;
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
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, `${JSON.stringify(draft, null, 2)}\n`, 'utf8');
        await rename(tmp, file);
      } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
      }
      this.data = draft;
      return structuredClone(value);
    });
  }
}
