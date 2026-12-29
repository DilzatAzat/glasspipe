import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { fileDiff } from './diff.js';
import { FileAccessError, type ReadOptions } from './files.js';
import { readGitState } from './freshness.js';
import { ProjectError, type ProjectContext, type ProjectManager } from './projects.js';
import { RequestError, validateNewRequest, validateRequestPatch } from './requests.js';
import { RunError } from './runs.js';
import { DEFAULT_LIMIT, search } from './search.js';
import { ReadOnlyError, StoreError } from './store.js';

export const viewerUri = 'ui://glasspipe/viewer';
const mimeType = 'text/html;profile=mcp-app';
const _meta = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } };
const fallback = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Glasspipe</title><body>地图暂不可用，请打开对话中的本地链接。</body></html>';

async function viewerHtml(webRoot?: string | null) {
  // The release keeps mcp-app alongside web; a standalone build keeps it alongside this module.
  const files: (string | URL)[] = [new URL('./mcp-app/viewer.html', import.meta.url)];
  if (webRoot && path.isAbsolute(webRoot)) files.unshift(path.join(path.dirname(webRoot), 'mcp-app/viewer.html'));
  for (const file of files) {
    try {
      return await readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return fallback;
}

const reads = {
  boards: [], file: ['path', 'around_line', 'context', 'text', 'symbol'], diff: ['path', 'base'],
  search: ['q', 'limit'], activity: [], requests: [], runs: [], run: ['run_id'],
};
const writes = {
  createRequest: { id: null, fields: ['board_id', 'node_id', 'error_case_index', 'scope_label', 'target_message', 'instruction'] },
  updateRequest: { id: 'request_id', fields: ['state', 'instruction', 'expected_revision'] },
  deleteRequest: { id: 'request_id', fields: null },
  rescan: { id: null, fields: null },
  deleteRun: { id: 'run_id', fields: null },
};
type ReadOp = keyof typeof reads;
type WriteOp = keyof typeof writes;

function readOptions(params: URLSearchParams): ReadOptions {
  const opts: ReadOptions = {};
  const around = params.get('around_line');
  const context = params.get('context');
  const text = params.get('text');
  const symbol = params.get('symbol');
  if (around && /^\d+$/.test(around)) opts.around_line = Number(around);
  if (context && /^\d+$/.test(context)) opts.context = Number(context);
  if (text) opts.text = text;
  if (symbol) opts.symbol = symbol;
  return opts;
}

/** Shared with REST after the caller has acquired a project lease. */
export async function projectRead(manager: ProjectManager, ctx: ProjectContext, op: ReadOp, params = new URLSearchParams()) {
  const project_id = ctx.id;
  // ProjectFiles already blocks .env and .env.*; also cover suffixes without a dot.
  if ((op === 'file' || op === 'diff') && /(^|[\\/])\.env/i.test(params.get('path') ?? '')) {
    throw new FileAccessError(403, 'Path is blocked');
  }
  switch (op) {
    case 'boards': return manager.publishedSnapshot(ctx);
    case 'activity': return { project_id, activity: ctx.watcher?.current() ?? null };
    case 'requests': return { project_id, requests: ctx.requests.list() };
    case 'runs': return { project_id, runs: manager.runsOf(ctx) };
    case 'run': {
      const id = params.get('run_id');
      const run = manager.runsOf(ctx).find((r) => r.id === id);
      if (!run) throw new ProjectError(404, `Run "${id}" not found`, 'NOT_FOUND');
      return { project_id, run };
    }
    case 'search': {
      const query = params.get('q') ?? '';
      const limit = Number(params.get('limit') ?? DEFAULT_LIMIT);
      return { project_id, query, hits: search(query, ctx.store.boardsView(), ctx.coldStart, limit, ctx.freshness.node_freshness) };
    }
    case 'file':
      if (ctx.isDemo) throw new ProjectError(404, 'Demo project has no local repository', 'NOT_FOUND');
      if (!ctx.files) throw new ProjectError(404, 'No project directory configured', 'NOT_FOUND');
      return { project_id, ...(await ctx.files.read(params.get('path') ?? '', readOptions(params))) };
    case 'diff':
      if (ctx.isDemo || !ctx.dir) throw new ProjectError(404, 'Demo project has no local repository', 'NOT_FOUND');
      return { project_id, ...(await fileDiff(ctx.dir, params.get('path') ?? '', params.get('base'))) };
  }
}

/** A single validation, commit and notification path for both transports. */
export async function projectMutate(manager: ProjectManager, ctx: ProjectContext, op: WriteOp, id = '', body: Record<string, unknown> = {}) {
  manager.writableContext(ctx);
  const project_id = ctx.id;
  switch (op) {
    case 'createRequest': {
      const input = validateNewRequest(body);
      const head = ctx.dir ? (await readGitState(ctx.dir, []).catch(() => null))?.head ?? null : null;
      const request = await ctx.requests.create(input, ctx.store.boardsView(), head);
      manager.requestsChanged(ctx);
      return { project_id, request, requests: ctx.requests.list() };
    }
    case 'updateRequest': {
      const request = await ctx.requests.update(id, validateRequestPatch(body));
      manager.requestsChanged(ctx);
      return { project_id, request, requests: ctx.requests.list() };
    }
    case 'deleteRequest':
      await ctx.requests.remove(id);
      manager.requestsChanged(ctx);
      return { project_id, deleted: true, requests: ctx.requests.list() };
    case 'deleteRun':
      if (id.startsWith('session-')) {
        throw new ProjectError(400, 'Runs from local AI sessions are captured automatically and cannot be changed or deleted', 'INVALID_INPUT');
      }
      await ctx.runs.remove(id);
      manager.runsChanged(ctx);
      return { project_id, deleted: true, runs: manager.runsOf(ctx) };
    case 'rescan': return manager.rescan(ctx);
  }
}

export function projectErrorInfo(err: unknown): { status: number; message: string; code: string; projectId?: string } | null {
  if (err instanceof FileAccessError) return { status: err.status, message: err.message, code: statusCode(err.status) };
  if (err instanceof ProjectError) return { status: err.status, message: err.message, code: err.code, projectId: err.projectId };
  if (err instanceof ReadOnlyError) return { status: 403, message: err.message, code: 'DEMO_READ_ONLY' };
  if (err instanceof RequestError || err instanceof RunError) {
    return { status: err.status, message: err.message, code: err.code ?? statusCode(err.status) };
  }
  if (err instanceof StoreError) return { status: 400, message: err.message, code: 'INVALID_INPUT' };
  return null;
}

/** Machine code for a store error without its own code. */
function statusCode(status: number): string {
  if (status === 404) return 'NOT_FOUND';
  if (status === 403) return 'ACCESS_DENIED';
  if (status === 409) return 'REQUEST_STATE_CONFLICT';
  if (status === 500) return 'INTERNAL';
  return 'INVALID_INPUT';
}

function invalid(message: string): never {
  throw new ProjectError(400, message, 'INVALID_INPUT');
}

function envelope(result: Record<string, unknown>): CallToolResult {
  return {
    ...(result.ok ? {} : { isError: true }),
    structuredContent: result,
    content: [{ type: 'text', text: JSON.stringify(result) }],
  };
}

const readSchema = z.strictObject({
  project_id: z.string().min(1),
  op: z.enum(Object.keys(reads) as ReadOp[]),
  args: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const writeSchema = z.strictObject({
  project_id: z.string().min(1),
  op: z.enum(Object.keys(writes) as WriteOp[]),
  args: z.record(z.string(), z.string()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
});

// Advertise the strict schema, but defer parsing until inside the guarded handler.
// Otherwise the SDK either strips unexpected fields or emits an unstructured error.
function bridgeInput(schema: z.ZodObject) {
  return z.looseObject({}).meta(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }));
}

function checkKeys(object: object, allowed: string[]) {
  for (const key of Object.keys(object)) if (!allowed.includes(key)) invalid(`Unexpected field: ${key}`);
}

function prepareRead(input: unknown) {
  const parsed = readSchema.safeParse(input);
  if (!parsed.success) invalid('Invalid read operation or arguments');
  const { op, args = {} } = parsed.data;
  checkKeys(args, reads[op]);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) {
    const text = String(value);
    if (text.length > 8192 || text.includes('\0')) invalid(`Invalid argument: ${key}`);
    params.set(key, text);
  }
  if (op === 'run' && !params.get('run_id')) invalid('Missing run_id');
  return (manager: ProjectManager, ctx: ProjectContext) => projectRead(manager, ctx, op, params);
}

function prepareWrite(input: unknown) {
  const parsed = writeSchema.safeParse(input);
  if (!parsed.success) invalid('Invalid mutation or arguments');
  const { op, args = {}, body } = parsed.data;
  const spec = writes[op];
  checkKeys(args, spec.id ? [spec.id] : []);
  const id = spec.id ? args[spec.id] : '';
  if (spec.id && (!id || id.length > 512 || /[\x00-\x1f\x7f]/.test(id))) invalid(`Invalid ${spec.id}`);
  if (spec.fields) {
    if (!body) invalid('Missing body');
    checkKeys(body, spec.fields);
    if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024) invalid('Body exceeds 64 KB');
  } else if (body !== undefined) invalid(`${op} takes no body`);
  return (manager: ProjectManager, ctx: ProjectContext) => projectMutate(manager, ctx, op, id, body);
}

export function registerMcpApp(
  server: McpServer,
  manager: ProjectManager,
  webRoot: string | null | undefined,
  pickCtx: (id: string) => Promise<ProjectContext>,
  guarded: (fn: () => Promise<CallToolResult>) => Promise<CallToolResult>,
) {
  server.registerResource('glasspipe-viewer', viewerUri, { mimeType, _meta }, async () => ({
    contents: [{ uri: viewerUri, mimeType, _meta, text: await viewerHtml(webRoot) }],
  }));

  function call(input: Record<string, unknown>, write: boolean) {
    const project_id = typeof input.project_id === 'string' ? input.project_id : undefined;
    return guarded(async () => {
      try {
        if (!project_id?.trim()) invalid('Missing project_id');
        const execute = write ? prepareWrite(input) : prepareRead(input);
        const ctx = await pickCtx(project_id);
        if (ctx.id !== project_id) throw new ProjectError(409, 'Project changed', 'PROJECT_MISMATCH', ctx.id);
        const data = await execute(manager, ctx);
        return envelope({ ok: true, project_id, data });
      } catch (e) {
        const info = projectErrorInfo(e);
        const status = info?.status ?? 500;
        return envelope({
          ok: false, status,
          error: {
            error: info?.message ?? 'Internal server error', code: info?.code ?? 'INTERNAL',
            project_id: info?.projectId ?? project_id, retryable: !write && status === 503,
          },
        });
      }
    });
  }
  const appOnly = { ui: { visibility: ['app'] } };
  server.registerTool('glasspipe_app_read', {
    inputSchema: bridgeInput(readSchema), annotations: { readOnlyHint: true }, _meta: appOnly,
  }, (input) => call(input, false));
  server.registerTool('glasspipe_app_mutate', {
    inputSchema: bridgeInput(writeSchema), annotations: { readOnlyHint: false }, _meta: appOnly,
  }, (input) => call(input, true));
}
