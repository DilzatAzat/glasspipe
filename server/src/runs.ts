import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { effectiveAnchors } from './anchors.js';
import { Mutex } from './mutex.js';
import { redact } from './sessions.js';
import { StoreError } from './store.js';
import {
  boardDimension,
  RUN_SOURCES,
  RUN_STATUSES,
  SPAN_STATUSES,
  TOOL_KINDS,
  type HarnessRun,
  type LiveActivity,
  type LiveAgentEvent,
  type PipelineBoard,
  type RunSource,
  type RunSpan,
  type RunStatus,
  type SpanStatus,
  type ToolKind,
} from './types.js';

/**
 * Harness runs (docs/CONTRACT.md §6): a run is one execution of a harness, an agent session
 * or a pipeline, made of ordered spans (tool calls and decisions). Runs reported over REST
 * or MCP are stored per project in <state_root>/projects/<id>/runs.json, never in the
 * repository. Runs for local Claude Code / Codex sessions are synthesized from the watcher's
 * live events on every snapshot and never stored.
 *
 * Every text field passes through redact() before it is stored or sent, so tokens and
 * passwords that a harness pastes into a summary do not leak to the browser or the disk.
 */

export const MAX_PERSISTED_RUNS = 30;
const MAX_SPANS = 300;
const MAX_TITLE = 200;
const MAX_TEXT = 2000;
const MAX_LABEL = 80;
const MAX_FILES = 50;

export class RunError extends StoreError {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

interface RunsFile {
  version: 1;
  next_seq: number;
  runs: HarnessRun[];
}

export interface NewRun {
  harness: string;
  title: string;
  trigger?: string;
  source: Exclude<RunSource, 'session'>;
}

export interface SpanInput {
  span_id?: string;
  stage?: string;
  tool_kind: ToolKind;
  tool_name: string;
  title: string;
  input_summary?: string;
  output_summary?: string;
  decision_reason?: string;
  status?: SpanStatus;
  board_id?: string | null;
  node_id?: string | null;
  files?: string[];
  duration_ms?: number | null;
  cost_label?: string | null;
}

export interface FinishInput {
  status: Exclude<RunStatus, 'running'>;
  summary?: string;
  total_duration_ms?: number | null;
  total_cost_label?: string | null;
}

// ---------------------------------------------------------------------------
// Validation (REST bodies; MCP input is validated by zod and then by the same helpers)
// ---------------------------------------------------------------------------

/** Trimmed, redacted, length-checked text; undefined when absent or empty and optional. */
function text(value: unknown, field: string, max: number, required: boolean): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) throw new RunError(400, `"${field}" is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw new RunError(400, `"${field}" must be a string`);
  const t = value.trim();
  if (!t) {
    if (required) throw new RunError(400, `"${field}" must not be empty`);
    return undefined;
  }
  if ([...t].length > max) throw new RunError(400, `"${field}" exceeds ${max} characters`);
  return redact(t);
}

function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[], fallback?: T): T {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    throw new RunError(400, `"${field}" is required`);
  }
  if (!allowed.includes(value as T)) throw new RunError(400, `"${field}" must be one of ${allowed.join(', ')}`);
  return value as T;
}

function duration(value: unknown, field: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RunError(400, `"${field}" must be a non-negative number of milliseconds`);
  }
  return Math.round(value);
}

function ref(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new RunError(400, `"${field}" must be a string`);
  return value.trim().slice(0, MAX_TITLE) || null;
}

function files(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new RunError(400, '"files" must be an array of repo-relative paths');
  const out = new Set<string>();
  for (const f of value) {
    if (typeof f !== 'string') throw new RunError(400, '"files" must be an array of repo-relative paths');
    const p = f.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    if (p && p.length <= 400) out.add(p);
    if (out.size >= MAX_FILES) break;
  }
  return [...out];
}

export function validateNewRun(body: Record<string, unknown>, defaultSource: NewRun['source'] = 'api'): NewRun {
  const source = oneOf(body.source, 'source', RUN_SOURCES, defaultSource);
  if (source === 'session') throw new RunError(400, '"session" runs are created automatically from local AI sessions');
  return {
    harness: text(body.harness, 'harness', MAX_LABEL, true)!,
    title: text(body.title, 'title', MAX_TITLE, true)!,
    trigger: text(body.trigger, 'trigger', MAX_TEXT, false),
    source,
  };
}

export function validateSpan(body: Record<string, unknown>): SpanInput {
  const spanId = body.span_id === undefined || body.span_id === null ? undefined : text(body.span_id, 'span_id', MAX_LABEL, true);
  return {
    span_id: spanId,
    stage: text(body.stage, 'stage', MAX_LABEL, false),
    tool_kind: oneOf(body.tool_kind, 'tool_kind', TOOL_KINDS),
    tool_name: text(body.tool_name, 'tool_name', MAX_TITLE, true)!,
    title: text(body.title, 'title', MAX_TITLE, true)!,
    input_summary: text(body.input_summary, 'input_summary', MAX_TEXT, false),
    output_summary: text(body.output_summary, 'output_summary', MAX_TEXT, false),
    decision_reason: text(body.decision_reason, 'decision_reason', MAX_TEXT, false),
    status: body.status === undefined ? undefined : oneOf(body.status, 'status', SPAN_STATUSES),
    board_id: ref(body.board_id, 'board_id'),
    node_id: ref(body.node_id, 'node_id'),
    files: files(body.files),
    duration_ms: duration(body.duration_ms, 'duration_ms'),
    cost_label: body.cost_label === null ? null : text(body.cost_label, 'cost_label', MAX_LABEL, false),
  };
}

export function validateFinish(body: Record<string, unknown>): FinishInput {
  const status = oneOf(body.status, 'status', RUN_STATUSES);
  if (status === 'running') throw new RunError(400, '"status" must be ok, error or cancelled');
  return {
    status,
    summary: text(body.summary, 'summary', MAX_TEXT, false),
    total_duration_ms: duration(body.total_duration_ms, 'total_duration_ms'),
    total_cost_label: body.total_cost_label === null ? null : text(body.total_cost_label, 'total_cost_label', MAX_LABEL, false),
  };
}

// ---------------------------------------------------------------------------
// Matching files to map nodes
// ---------------------------------------------------------------------------

function covers(anchorPath: string, file: string): boolean {
  const a = anchorPath.replace(/\/+$/, '');
  return file === a || file.startsWith(`${a}/`);
}

/**
 * Best (board_id, node_id) for a set of repo-relative files: the node whose anchors cover
 * the most of the files, preferring exact file anchors over directories, journey boards over
 * architecture boards, and then board / node order. Null when nothing matches.
 */
export function matchNode(
  boards: Readonly<Record<string, PipelineBoard>>,
  paths: string[],
): { board_id: string; node_id: string } | null {
  if (paths.length === 0) return null;
  let best: { board_id: string; node_id: string; score: number } | null = null;
  const ordered = Object.values(boards).sort(
    (a, b) => Number(boardDimension(b) === 'journey') - Number(boardDimension(a) === 'journey'),
  );
  ordered.forEach((board, bi) => {
    const journey = boardDimension(board) === 'journey';
    for (const node of board.nodes ?? []) {
      const anchors = effectiveAnchors(node);
      if (anchors.length === 0) continue;
      let hits = 0;
      let exact = 0;
      for (const f of paths) {
        const hit = anchors.filter((a) => covers(a.path, f));
        if (hit.length === 0) continue;
        hits += 1;
        if (hit.some((a) => a.path === f)) exact += 1;
      }
      if (hits === 0) continue;
      // Tuple-ish score: coverage first, then exactness, then dimension, then fewer anchors.
      const score = hits * 1e6 + exact * 1e4 + (journey ? 1e3 : 0) - Math.min(anchors.length, 999) - bi * 1e-3;
      if (!best || score > best.score) best = { board_id: board.board_id, node_id: node.id, score };
    }
  });
  const found = best as { board_id: string; node_id: string } | null;
  return found ? { board_id: found.board_id, node_id: found.node_id } : null;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

function newestFirst(runs: HarnessRun[]): HarnessRun[] {
  return [...runs].sort(
    (a, b) => b.updated_at.localeCompare(a.updated_at) || b.started_at.localeCompare(a.started_at) || b.id.localeCompare(a.id, 'en', { numeric: true }),
  );
}

function spanId(seq: number): string {
  return `SP-${String(seq).padStart(2, '0')}`;
}

export class RunStore {
  private data: RunsFile = { version: 1, next_seq: 1, runs: [] };
  private readonly lock = new Mutex();
  private loaded = false;

  /**
   * `file` is null for the read-only demo, whose runs come from `memoryRuns`.
   */
  constructor(
    private readonly file: string | null,
    private readonly projectId: string,
    private readonly memoryRuns: HarnessRun[] = [],
  ) {}

  get readOnly(): boolean {
    return this.file === null;
  }

  async init(): Promise<void> {
    await this.lock.run(async () => {
      this.loaded = true;
      if (!this.file) {
        this.data = { version: 1, next_seq: 1, runs: structuredClone(this.memoryRuns) };
        return;
      }
      try {
        const parsed = JSON.parse(await readFile(this.file, 'utf8')) as Partial<RunsFile>;
        if (parsed.version === 1 && Array.isArray(parsed.runs)) {
          const runs = parsed.runs.filter((r) => r && typeof r.id === 'string' && Array.isArray(r.spans));
          this.data = {
            version: 1,
            runs,
            next_seq: typeof parsed.next_seq === 'number' && parsed.next_seq > 0 ? parsed.next_seq : runs.length + 1,
          };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[runs] could not read ${this.file}: ${(err as Error).message}; starting empty`);
        }
      }
    });
  }

  /** Newest first. */
  list(): HarnessRun[] {
    return structuredClone(newestFirst(this.data.runs));
  }

  get(id: string): HarnessRun | undefined {
    const r = this.data.runs.find((x) => x.id === id);
    return r ? structuredClone(r) : undefined;
  }

  async start(input: NewRun): Promise<HarnessRun> {
    return this.write((data, now) => {
      const run: HarnessRun = {
        id: `RUN-${String(data.next_seq).padStart(2, '0')}`,
        project_id: this.projectId,
        source: input.source,
        harness: input.harness,
        title: input.title,
        ...(input.trigger ? { trigger: input.trigger } : {}),
        status: 'running',
        summary: null,
        total_duration_ms: null,
        total_cost_label: null,
        spans: [],
        started_at: now,
        ended_at: null,
        updated_at: now,
      };
      data.next_seq += 1;
      data.runs.push(run);
      trim(data);
      return run;
    });
  }

  /**
   * Adds a span, or updates span `span_id` in place (e.g. running -> ok). Missing board/node
   * are matched from `files` against the project's map.
   */
  async recordSpan(
    runId: string,
    input: SpanInput,
    boards: Readonly<Record<string, PipelineBoard>>,
  ): Promise<{ span: RunSpan; run: HarnessRun }> {
    let span!: RunSpan;
    const run = await this.write((data, now) => {
      const run = data.runs.find((r) => r.id === runId);
      if (!run) throw new RunError(404, `Run "${runId}" not found`);
      if (run.status !== 'running') {
        throw new RunError(409, `Run ${run.id} is already ${run.status}; start a new run to record more steps.`);
      }
      const explicit = input.board_id !== undefined || input.node_id !== undefined;
      if (input.board_id && !boards[input.board_id]) throw new RunError(400, `Board "${input.board_id}" not found`);
      if (input.board_id && input.node_id && !boards[input.board_id].nodes.some((n) => n.id === input.node_id)) {
        throw new RunError(400, `Node "${input.node_id}" not found on board "${input.board_id}"`);
      }
      const existing = input.span_id ? run.spans.find((s) => s.id === input.span_id) : undefined;
      const status = input.status ?? 'ok';
      const finished = status !== 'running';
      const matched = !explicit && input.files?.length ? matchNode(boards, input.files) : null;
      if (existing) {
        // In-place update: only the fields that were sent change.
        existing.tool_kind = input.tool_kind;
        existing.tool_name = input.tool_name;
        existing.title = input.title;
        if (input.stage !== undefined) existing.stage = input.stage;
        if (input.input_summary !== undefined) existing.input_summary = input.input_summary;
        if (input.output_summary !== undefined) existing.output_summary = input.output_summary;
        if (input.decision_reason !== undefined) existing.decision_reason = input.decision_reason;
        if (input.files !== undefined) existing.files = input.files;
        if (input.duration_ms !== undefined) existing.duration_ms = input.duration_ms;
        if (input.cost_label !== undefined) existing.cost_label = input.cost_label;
        if (explicit) {
          existing.board_id = input.board_id ?? null;
          existing.node_id = input.node_id ?? null;
        } else if (matched) {
          existing.board_id = matched.board_id;
          existing.node_id = matched.node_id;
        }
        existing.status = status;
        existing.ended_at = finished ? (existing.ended_at ?? now) : null;
        if (finished && existing.duration_ms == null) {
          existing.duration_ms = Math.max(0, Date.parse(now) - Date.parse(existing.started_at));
        }
        span = existing;
      } else {
        if (run.spans.length >= MAX_SPANS) throw new RunError(409, `Run ${run.id} already has ${MAX_SPANS} steps`);
        const seq = run.spans.length + 1;
        const id = input.span_id ?? spanId(seq);
        span = {
          id,
          seq,
          ...(input.stage ? { stage: input.stage } : {}),
          tool_kind: input.tool_kind,
          tool_name: input.tool_name,
          title: input.title,
          ...(input.input_summary ? { input_summary: input.input_summary } : {}),
          ...(input.output_summary ? { output_summary: input.output_summary } : {}),
          ...(input.decision_reason ? { decision_reason: input.decision_reason } : {}),
          status,
          board_id: explicit ? (input.board_id ?? null) : (matched?.board_id ?? null),
          node_id: explicit ? (input.node_id ?? null) : (matched?.node_id ?? null),
          ...(input.files?.length ? { files: input.files } : {}),
          duration_ms: input.duration_ms ?? null,
          cost_label: input.cost_label ?? null,
          started_at: now,
          ended_at: finished ? now : null,
        };
        run.spans.push(span);
      }
      run.updated_at = now;
      return run;
    });
    return { span: structuredClone(run.spans.find((s) => s.id === span.id)!), run };
  }

  async finish(runId: string, input: FinishInput): Promise<HarnessRun> {
    return this.write((data, now) => {
      const run = data.runs.find((r) => r.id === runId);
      if (!run) throw new RunError(404, `Run "${runId}" not found`);
      if (run.status !== 'running') throw new RunError(409, `Run ${run.id} is already ${run.status}`);
      run.status = input.status;
      if (input.summary !== undefined) run.summary = input.summary;
      run.total_duration_ms =
        input.total_duration_ms !== undefined ? input.total_duration_ms : Math.max(0, Date.parse(now) - Date.parse(run.started_at));
      if (input.total_cost_label !== undefined) run.total_cost_label = input.total_cost_label;
      // Steps still marked running when the run ends did not complete.
      for (const s of run.spans) {
        if (s.status === 'running') {
          s.status = input.status === 'ok' ? 'ok' : 'skipped';
          s.ended_at = now;
        }
      }
      run.ended_at = now;
      run.updated_at = now;
      trim(data);
      return run;
    });
  }

  async remove(runId: string): Promise<HarnessRun> {
    return this.write((data) => {
      const i = data.runs.findIndex((r) => r.id === runId);
      if (i < 0) throw new RunError(404, `Run "${runId}" not found`);
      return data.runs.splice(i, 1)[0];
    });
  }

  flush(): Promise<void> {
    return this.lock.idle();
  }

  /** Mutates a copy, writes it atomically, then swaps it in (same pattern as BoardStore). */
  private write(mutator: (data: RunsFile, now: string) => HarnessRun): Promise<HarnessRun> {
    if (!this.file) return Promise.reject(new RunError(403, 'Demo project is read-only'));
    const file = this.file;
    return this.lock.run(async () => {
      if (!this.loaded) throw new StoreError('Run store not initialized');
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

/**
 * Keeps at most MAX_PERSISTED_RUNS: finished runs go first, oldest first. Running runs are
 * only dropped when more than MAX_PERSISTED_RUNS of them are running at once.
 */
function trim(data: RunsFile): void {
  if (data.runs.length <= MAX_PERSISTED_RUNS) return;
  const byAge = [...data.runs].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  const drop = new Set<HarnessRun>();
  for (const r of byAge) {
    if (data.runs.length - drop.size <= MAX_PERSISTED_RUNS) break;
    if (r.status !== 'running') drop.add(r);
  }
  for (const r of byAge) {
    if (data.runs.length - drop.size <= MAX_PERSISTED_RUNS) break;
    drop.add(r);
  }
  data.runs = data.runs.filter((r) => !drop.has(r));
}

// ---------------------------------------------------------------------------
// Runs synthesized from local AI sessions (read-only, never stored)
// ---------------------------------------------------------------------------

const HARNESS_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

const ACTION_KIND: Record<LiveAgentEvent['action'], ToolKind> = {
  read: 'file',
  edit: 'file',
  write: 'file',
  command: 'cli',
  search: 'file',
  other: 'other',
};

const ACTION_STAGE: Record<LiveAgentEvent['action'], string> = {
  read: '读文件',
  edit: '改文件',
  write: '写文件',
  command: '运行命令',
  search: '搜索代码',
  other: '工具调用',
};

/** Tool kind from the raw tool name, refining the action kind (MCP, browser, web fetch). */
function toolKind(e: LiveAgentEvent): ToolKind {
  const tool = e.tool.toLowerCase();
  if (tool.startsWith('mcp__') || tool.includes('mcp')) {
    if (/playwright|browser|chrome/.test(tool)) return 'browser';
    if (/feishu|lark/.test(tool)) return 'feishu';
    return 'mcp';
  }
  if (/^web(fetch|search)$|^fetch$/.test(tool)) return 'http';
  return ACTION_KIND[e.action] ?? 'other';
}

/**
 * One read-only run per local agent with tool calls in the live events, spans in
 * chronological order. Each span links to the map node the watcher matched for that event
 * (journey boards first), else to the best node for its files.
 */
export function synthesizeSessionRuns(
  projectId: string,
  activity: LiveActivity | null | undefined,
  boards: Readonly<Record<string, PipelineBoard>>,
): HarnessRun[] {
  const events = activity?.live_events ?? [];
  if (events.length === 0) return [];
  // Event id -> matched node keys from node_matches.
  const linked = new Map<string, string[]>();
  for (const [key, m] of Object.entries(activity?.node_matches ?? {})) {
    for (const e of m.live_events ?? []) linked.set(e.id, [...(linked.get(e.id) ?? []), key]);
  }
  const dims = new Map(Object.values(boards).map((b) => [b.board_id, boardDimension(b)]));
  const byAgent = new Map<string, LiveAgentEvent[]>();
  for (const e of events) byAgent.set(e.agent, [...(byAgent.get(e.agent) ?? []), e]);

  const runs: HarnessRun[] = [];
  for (const [agent, list] of byAgent) {
    const ordered = [...list].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
    const spans: RunSpan[] = ordered.map((e, i) => {
      const keys = (linked.get(e.id) ?? []).sort(
        (a, b) => Number(dims.get(b.split(':')[0]) === 'journey') - Number(dims.get(a.split(':')[0]) === 'journey'),
      );
      const key = keys[0];
      const sep = key ? key.indexOf(':') : -1;
      const match = key ? { board_id: key.slice(0, sep), node_id: key.slice(sep + 1) } : matchNode(boards, e.files);
      const next = ordered[i + 1];
      return {
        id: `SP-${String(i + 1).padStart(2, '0')}`,
        seq: i + 1,
        stage: ACTION_STAGE[e.action] ?? '工具调用',
        tool_kind: toolKind(e),
        tool_name: e.tool,
        title: redact(e.summary || e.tool),
        ...(e.files.length ? { files: e.files } : {}),
        status: e.is_live && !next ? 'running' : 'ok',
        board_id: match?.board_id ?? null,
        node_id: match?.node_id ?? null,
        duration_ms: null,
        cost_label: null,
        started_at: e.timestamp,
        ended_at: next ? next.timestamp : e.is_live ? null : e.timestamp,
      };
    });
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const live = ordered.some((e) => e.is_live);
    const harness = HARNESS_NAMES[agent] ?? agent;
    runs.push({
      id: `session-${agent}`,
      project_id: projectId,
      source: 'session',
      harness,
      title: `${harness} 本机会话`,
      trigger: '本机 AI 会话的工具调用（自动采集）',
      status: live ? 'running' : 'ok',
      summary: `${spans.length} 次工具调用${live ? '，仍在进行' : ''}`,
      total_duration_ms: Math.max(0, Date.parse(last.timestamp) - Date.parse(first.timestamp)),
      total_cost_label: null,
      spans,
      started_at: first.timestamp,
      ended_at: live ? null : last.timestamp,
      updated_at: last.timestamp,
    });
  }
  return runs;
}

/** Persisted and session runs together, newest first. */
export function mergeRuns(persisted: HarnessRun[], session: HarnessRun[]): HarnessRun[] {
  return newestFirst([...persisted, ...session]);
}
