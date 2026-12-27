import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { autoLayout } from './layout.js';
import { defaultBoardTitle } from './seed.js';
import { summarizeChildBoard } from './rollup.js';
import { anchorsFromModulePath, cleanAnchors, modulePathFromAnchors } from './anchors.js';
import { readGitState } from './freshness.js';
import type { ProjectContext, ProjectManager } from './projects.js';
import { StoreError, type MutationResult } from './store.js';
import { cleanFiles } from './requests.js';
import {
  AI_REQUEST_STATES,
  BOARD_VIEW_MODES,
  EDGE_KINDS,
  NODE_KINDS,
  NODE_STATUSES,
  type CodeAnchor,
  type HumanNote,
  type PipelineBoard,
  type PipelineEdge,
  type PipelineNode,
} from './types.js';

export type MutatingTool = 'sync_pipeline' | 'upsert_nodes' | 'assign_task' | 'update_node' | 'log_detail';

const DEFAULT_BOARD = 'live';

const boardId = z.string().min(1).default(DEFAULT_BOARD).describe('Target board id. Defaults to "live".');
const nodeId = z.string().min(1).describe('Id of an existing node on the board.');
const status = z.enum(NODE_STATUSES);
const position = z.object({ x: z.number(), y: z.number() });
const specShape = {
  responsibility: z.string().optional(),
  inputs: z.array(z.string()).optional(),
  outputs: z.array(z.string()).optional(),
};
const spec = z.object(specShape);
const layer = z.string().nullable().describe('Architecture layer / column, e.g. "Client", "Core", "Storage".');
const modulePath = z.string().nullable().describe('Source path owned by the module, e.g. "server/src/store.ts".');
const currentTask = z.string().nullable().describe('What the assignee is doing in this module right now. "" or null clears it.');
const kind = z.enum(NODE_KINDS).describe('Node role: module (default), page, action, branch, outcome or error.');
const viewMode = z.enum(BOARD_VIEW_MODES).describe('"architecture" (layer columns, default) or "tree" (left-to-right behavior tree).');
const childBoardId = z.string().nullable().describe('Board to drill down into from this node. "" or null removes the link.');
const trigger = z.string().nullable().describe('User action, event or API call that triggers this node. "" or null clears it.');
const outcome = z.string().nullable().describe('Success output, UI state or side effect. "" or null clears it.');
const errorCases = z
  .array(
    z.object({
      condition: z.string().min(1).describe('Exact condition that triggers the error.'),
      code: z.string().optional().describe('HTTP status or internal code.'),
      message: z.string().min(1).describe('Exact user-facing message.'),
      suggestion: z.string().optional().describe('Recovery guidance.'),
      anchor_id: z.string().optional().describe('Id of the node anchor where this error is raised.'),
    }),
  )
  .describe('Error conditions with codes, exact messages and suggestions. [] clears them.');
const parentRef = z.string().nullable();
const projectId = z
  .string()
  .min(1)
  .describe(
    'Project this call is about (project_id from get_cold_start_context or claim_request). Pass it on every call of a ' +
      'task, so switching projects in the browser midway never redirects your writes. Omit only for one-off calls on the active project.',
  );
const anchorsSchema = z
  .array(
    z.object({
      id: z.string().min(1).optional(),
      path: z.string().min(1).describe('One repo-relative file or directory. Never "a + b".'),
      symbol: z.string().min(1).optional().describe('Function, class, constant, component or route name in the file.'),
      text: z.string().min(1).optional().describe('Exact literal in the file, e.g. an error message or event key.'),
      note: z.string().optional(),
    }),
  )
  .describe('Code anchors. Authoritative over module_path; every anchor is checked against the repository.');
const edgeKind = z
  .enum(EDGE_KINDS)
  .describe('flow / branch / merge (tree boards), call / contains / deploy (architecture), guard (side trigger or early exit drawn as a dashed side branch).');
const plannedFlag = z
  .boolean()
  .describe('Blueprint node that has no code yet. Omit (or false) once anchors point at real code; anchors then clear it.');
const shortTitle = z.string().min(1).max(40).describe('Concise card label when the title is long.');

/** New or re-synced nodes are planned only when asked; re-sync without planned: true ends it. */
function plannedFields(planned: boolean | undefined): { planned?: true } {
  if (planned === true) return { planned: true };
  return {};
}
const edgeSchema = z.object({
  id: z.string().min(1).optional(),
  source: z.string().min(1),
  target: z.string().min(1),
  label: z.string().optional().describe('Condition or protocol, e.g. "404 私有或不存在" or "JSON-RPC".'),
  kind: edgeKind.optional(),
});
const humanNotes = z
  .array(
    z.object({
      id: z.string().min(1),
      text: z.string().min(1).max(2000),
      created_at: z.string().min(1),
      resolved: z.boolean().optional(),
    }),
  )
  .describe('Replaces the node\'s human notes. Omit to keep the existing notes for this node id.');
const detail = z.object({
  summary: z.string().optional(),
  files_changed: z.array(z.string()).optional(),
  blocker: z.string().nullable().optional(),
});

function ok(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** Runs a handler, turning StoreError into a readable tool error. */
async function guarded(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StoreError) return fail(err.message);
    console.error('[mcp] tool failed', err);
    return fail(`Internal error: ${(err as Error).message}`);
  }
}

function requireBoard(boards: Record<string, PipelineBoard>, id: string): PipelineBoard {
  const board = boards[id];
  if (!board) {
    const available = Object.keys(boards);
    throw new StoreError(
      `Board "${id}" not found. Available boards: ${available.length ? available.join(', ') : '(none)'}. ` +
        'Create it with sync_pipeline first.',
    );
  }
  return board;
}

function requireNode(board: PipelineBoard, id: string): PipelineNode {
  const node = board.nodes.find((n) => n.id === id);
  if (!node) {
    throw new StoreError(
      `Node "${id}" not found on board "${board.board_id}". Existing nodes: ${
        board.nodes.map((n) => n.id).join(', ') || '(none)'
      }.`,
    );
  }
  return node;
}

/** Empty strings clear a nullable text field, same as null. */
function clearable(value: string | null): string | null {
  return value === '' ? null : value;
}

function notesFor(
  provided: HumanNote[] | undefined,
  existing: PipelineBoard | undefined,
  nodeId: string,
): { human_notes?: HumanNote[] } {
  const notes = provided ?? existing?.nodes.find((n) => n.id === nodeId)?.human_notes;
  return notes && notes.length > 0 ? { human_notes: notes } : provided ? { human_notes: [] } : {};
}

/** Provided value wins (null clears, "" also clears); undefined keeps the existing value. */
function pick(value: string | null | undefined, existing: string | null | undefined): string | null | undefined {
  return value === undefined ? existing : clearable(value);
}

/** Drops keys whose value is undefined so merges never erase existing fields. */
function defined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Anchors plus the module_path display string derived from them.
 * - anchors given (non-empty): they win, module_path is rebuilt from them.
 * - anchors: [] : explicit clear of both anchors and module_path.
 * - only module_path: anchors are rebuilt from the new path ("" / null clears both).
 * - neither: no anchors, module_path null (new nodes).
 */
function anchorFields(
  anchors: CodeAnchor[] | undefined,
  modulePath: string | null | undefined,
): { anchors: CodeAnchor[]; module_path: string | null } {
  if (anchors !== undefined) {
    const clean = cleanAnchors(anchors);
    return { anchors: clean, module_path: modulePathFromAnchors(clean) };
  }
  const derived = anchorsFromModulePath(clearable(modulePath ?? null));
  return { anchors: derived, module_path: modulePathFromAnchors(derived) };
}

async function headOf(ctx: ProjectContext): Promise<string | null> {
  if (!ctx.dir) return null;
  return (await readGitState(ctx.dir, []).catch(() => null))?.head ?? null;
}

/** Human-readable problems with the anchors of the given nodes, after the write. */
async function anchorWarnings(ctx: ProjectContext, nodes: PipelineNode[]): Promise<string[]> {
  const ids = new Set(nodes.map((n) => n.id));
  const out: string[] = [];
  for (const [key, f] of Object.entries(ctx.freshness.node_freshness)) {
    const nodeId = key.slice(key.indexOf(':') + 1);
    if (!ids.has(nodeId)) continue;
    if (f.state === 'planned') continue; // blueprint: no code expected yet
    for (const a of f.resolved_anchors) {
      if (a.issue) out.push(`${key}: ${a.path}${a.symbol ? ` #${a.symbol}` : ''}${a.text ? ` "${a.text}"` : ''} — ${a.issue}`);
    }
    if (f.resolved_anchors.length === 0) out.push(`${key}: 没有源码锚点`);
  }
  return out;
}

export function createMcpServer(manager: ProjectManager): McpServer {
  const server = new McpServer({ name: 'glasspipe', version: '0.6.0' });

  /** Context of the active project, pinned once at the start of a tool call. */
  /** Writable context of an explicit project_id (else the active project), pinned for the whole call. */
  const pinWritable = (id?: string): Promise<ProjectContext> => manager.writableContextFor(id);

  /** Writes to the pinned ctx, then derives freshness and broadcasts in the project's queue. */
  async function write<T>(
    ctx: ProjectContext,
    event: MutatingTool,
    id: string,
    mutator: (boards: Record<string, PipelineBoard>, now: string) => T,
  ): Promise<MutationResult<T> & { project_id: string }> {
    const result = await ctx.store.mutate(id, mutator);
    // commit() broadcasts only when ctx is the project the browser shows (wsHub checks).
    await manager.commit(event, ctx, result);
    return { ...result, project_id: ctx.id };
  }

  server.registerTool(
    'sync_pipeline',
    {
      title: 'Sync pipeline',
      description:
        "Create or replace a board's nodes and edges. A board is either an architecture view (modules in layer " +
        'columns) or a behavior tree (view_mode "tree": page -> action -> branch -> outcome / error). ' +
        'Link a node to a deeper board with child_board_id to build drill-down hierarchies of any depth. ' +
        'Missing status defaults to "todo", missing spec/detail to {}. Nodes without a position are auto-laid out. ' +
        'title, description, view_mode and parent_* keep their existing values when omitted, and each node keeps ' +
        'its human_notes unless the call passes them.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        title: z.string().min(1).optional().describe('Display title. Keeps the existing title if omitted.'),
        description: z.string().optional().describe('Short summary of the system. Keeps the existing one if omitted.'),
        view_mode: viewMode.optional(),
        parent_board_id: parentRef.optional().describe('Board this one drills down from. null clears it.'),
        parent_node_id: parentRef.optional().describe('Node on the parent board that links here. null clears it.'),
        nodes: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              kind: kind.optional(),
              layer: layer.optional(),
              short_title: shortTitle.optional(),
              planned: plannedFlag.optional(),
              anchors: anchorsSchema.optional(),
              module_path: modulePath.optional(),
              child_board_id: childBoardId.optional(),
              trigger: trigger.optional(),
              outcome: outcome.optional(),
              error_cases: errorCases.optional(),
              human_notes: humanNotes.optional(),
              assignee: z.string().nullable().optional(),
              current_task: currentTask.optional(),
              status: status.optional(),
              position: position.optional(),
              spec: spec.optional(),
              detail: detail.optional(),
            }),
          )
          .describe('Full node list. Replaces all existing nodes.'),
        edges: z
          .array(edgeSchema)
          .default([])
          .describe('Full edge list. Replaces all existing edges. Ids default to "<source>-><target>".'),
      },
    },
    (args) =>
      guarded(async () => {
        const ctx = await pinWritable(args.project_id);
        const seen = new Set<string>();
        for (const n of args.nodes) {
          if (seen.has(n.id)) throw new StoreError(`Duplicate node id "${n.id}".`);
          seen.add(n.id);
        }
        const edgeIds = new Set<string>();
        const edges: PipelineEdge[] = args.edges.map((e) => {
          for (const end of [e.source, e.target]) {
            if (!seen.has(end)) throw new StoreError(`Edge ${e.source} -> ${e.target} references unknown node "${end}".`);
          }
          let id = e.id ?? `${e.source}->${e.target}`;
          if (edgeIds.has(id)) {
            if (e.id) throw new StoreError(`Duplicate edge id "${id}".`);
            let i = 2;
            while (edgeIds.has(`${id}#${i}`)) i += 1;
            id = `${id}#${i}`;
          }
          edgeIds.add(id);
          return defined({ id, source: e.source, target: e.target, label: e.label, kind: e.kind }) as PipelineEdge;
        });
        const head = await headOf(ctx);

        const result = await write(ctx, 'sync_pipeline', args.board_id, (boards, now) => {
          const existing = boards[args.board_id];
          const description = args.description ?? existing?.description;
          const view_mode = args.view_mode ?? existing?.view_mode;
          const parent_board_id = pick(args.parent_board_id, existing?.parent_board_id);
          const parent_node_id = pick(args.parent_node_id, existing?.parent_node_id);
          const positions = autoLayout(args.nodes, edges, view_mode);
          boards[args.board_id] = {
            board_id: args.board_id,
            title: args.title ?? existing?.title ?? defaultBoardTitle(args.board_id),
            ...(description !== undefined ? { description } : {}),
            ...(view_mode !== undefined ? { view_mode } : {}),
            ...(parent_board_id !== undefined ? { parent_board_id } : {}),
            ...(parent_node_id !== undefined ? { parent_node_id } : {}),
            synced_at_commit: head,
            nodes: args.nodes.map((n) => ({
              // Notes are written by people; a re-sync that omits them must not erase them.
              ...notesFor(n.human_notes, existing, n.id),
              id: n.id,
              title: n.title,
              ...(n.short_title ? { short_title: n.short_title } : {}),
              ...plannedFields(n.planned),
              kind: n.kind ?? 'module',
              layer: clearable(n.layer ?? null),
              ...anchorFields(n.anchors, n.module_path),
              child_board_id: clearable(n.child_board_id ?? null),
              trigger: clearable(n.trigger ?? null),
              outcome: clearable(n.outcome ?? null),
              error_cases: n.error_cases ?? [],
              assignee: clearable(n.assignee ?? null),
              current_task: clearable(n.current_task ?? null),
              status: n.status ?? 'done',
              position: positions.get(n.id)!,
              spec: n.spec ?? {},
              detail: n.detail ?? {},
              updated_at: now,
            })),
            edges,
            updated_at: now,
          };
        });
        return ok({ project_id: ctx.id, board_id: result.board_id, board: result.board, warnings: await anchorWarnings(ctx, result.board.nodes) });
      }),
  );

  server.registerTool(
    'assign_task',
    {
      title: 'Assign task',
      description:
        'Take over an architecture module: set the assignee, optionally describe the current task, ' +
        'and optionally merge fields into the module spec. Omit spec to keep the existing definition.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        node_id: nodeId,
        assignee: z.string().min(1).describe('Agent taking over the module, e.g. "claude" or "codex".'),
        current_task: z.string().optional().describe('What the agent is about to do in this module. Omit to keep the current value.'),
        spec: spec.optional().describe('Fields merged into the module spec; omitted fields are kept.'),
      },
    },
    (args) =>
      guarded(async () => {
        const result = await write(await pinWritable(args.project_id), 'assign_task', args.board_id, (boards, now) => {
          const node = requireNode(requireBoard(boards, args.board_id), args.node_id);
          node.assignee = args.assignee;
          if (args.current_task !== undefined) node.current_task = clearable(args.current_task);
          if (args.spec) node.spec = { ...node.spec, ...defined(args.spec) };
          node.updated_at = now;
          return node;
        });
        return ok({ project_id: result.project_id, board_id: result.board_id, node: result.value });
      }),
  );

  server.registerTool(
    'update_node',
    {
      title: 'Update node',
      description:
        'Update live takeover state, architecture metadata or behavior details on a node. ' +
        'assignee: null releases the node. "" or null clears current_task, layer, module_path, child_board_id, ' +
        'trigger and outcome; error_cases: [] clears the error list.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        node_id: nodeId,
        status: status.optional(),
        assignee: z.string().nullable().optional().describe('Agent working on the module; null releases it.'),
        current_task: currentTask.optional(),
        layer: layer.optional(),
        module_path: modulePath.optional(),
        kind: kind.optional(),
        child_board_id: childBoardId.optional(),
        trigger: trigger.optional(),
        outcome: outcome.optional(),
        error_cases: errorCases.optional().describe('Replaces the whole list. [] clears it.'),
      },
    },
    (args) =>
      guarded(async () => {
        const fields = [
          'status',
          'assignee',
          'current_task',
          'layer',
          'module_path',
          'kind',
          'child_board_id',
          'trigger',
          'outcome',
          'error_cases',
        ] as const;
        if (fields.every((f) => args[f] === undefined)) {
          return fail(`Nothing to update: pass at least one of ${fields.join(', ')}.`);
        }
        const result = await write(await pinWritable(args.project_id), 'update_node', args.board_id, (boards, now) => {
          const node = requireNode(requireBoard(boards, args.board_id), args.node_id);
          if (args.status !== undefined) node.status = args.status;
          if (args.assignee !== undefined) node.assignee = clearable(args.assignee);
          if (args.current_task !== undefined) node.current_task = clearable(args.current_task);
          if (args.layer !== undefined) node.layer = clearable(args.layer);
          // A new module_path replaces the anchors it is derived from; otherwise the old
          // anchors would win on normalization and the change would be silently dropped.
          if (args.module_path !== undefined) Object.assign(node, anchorFields(undefined, args.module_path));
          if (args.kind !== undefined) node.kind = args.kind;
          if (args.child_board_id !== undefined) node.child_board_id = clearable(args.child_board_id);
          if (args.trigger !== undefined) node.trigger = clearable(args.trigger);
          if (args.outcome !== undefined) node.outcome = clearable(args.outcome);
          if (args.error_cases !== undefined) node.error_cases = args.error_cases;
          node.updated_at = now;
          return node;
        });
        return ok({ project_id: result.project_id, board_id: result.board_id, node: result.value });
      }),
  );

  server.registerTool(
    'log_detail',
    {
      title: 'Log detail',
      description:
        'Merge work details into a node: summary, files_changed, blocker. Pass blocker as "" or null to clear it.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        node_id: nodeId,
        summary: z.string().optional(),
        files_changed: z.array(z.string()).optional(),
        blocker: z.string().nullable().optional(),
      },
    },
    (args) =>
      guarded(async () => {
        const result = await write(await pinWritable(args.project_id), 'log_detail', args.board_id, (boards, now) => {
          const node = requireNode(requireBoard(boards, args.board_id), args.node_id);
          const patch = defined({
            summary: args.summary,
            files_changed: args.files_changed,
            blocker: args.blocker === '' ? null : args.blocker,
          });
          node.detail = { ...node.detail, ...patch };
          node.updated_at = now;
          return node;
        });
        return ok({ project_id: result.project_id, board_id: result.board_id, node: result.value });
      }),
  );

  server.registerTool(
    'get_pipeline_context',
    {
      title: 'Get pipeline context',
      description:
        'Read a board. Without node_id returns the whole board and the list of boards; ' +
        'with node_id returns that node plus its incoming and outgoing edges, and, when the node links to an ' +
        'existing child board, child_board_summary with the active agents found anywhere below it. ' +
        'Nodes include human_notes: optimization requests people left; act on the unresolved ones.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        node_id: z.string().min(1).optional().describe('Optional node to focus on.'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const ctx = await manager.contextFor(args.project_id);
        const { boards } = ctx.store.snapshot();
        const board = requireBoard(boards, args.board_id);
        const project = { project_id: ctx.id, project_name: ctx.name, project_dir: ctx.dir, is_demo: ctx.isDemo, head_commit: ctx.freshness.head_commit };
        if (args.node_id === undefined) {
          const freshness = Object.fromEntries(
            board.nodes.map((n) => [n.id, ctx.freshness.node_freshness[`${board.board_id}:${n.id}`]?.state ?? 'unverified']),
          );
          return ok({ ...project, board_id: args.board_id, available_boards: Object.keys(boards), board, freshness });
        }
        const node = requireNode(board, args.node_id);
        const childSummary = node.child_board_id
          ? summarizeChildBoard(boards, board.board_id, node.child_board_id)
          : null;
        return ok({
          ...project,
          board_id: args.board_id,
          node,
          anchors: node.anchors ?? [],
          freshness: ctx.freshness.node_freshness[`${board.board_id}:${node.id}`] ?? { state: 'unverified', resolved_anchors: [] },
          human_notes: node.human_notes ?? [],
          incoming_edges: board.edges.filter((e) => e.target === node.id),
          outgoing_edges: board.edges.filter((e) => e.source === node.id),
          ...(childSummary ? { child_board_summary: childSummary } : {}),
        });
      }),
  );

  server.registerTool(
    'upsert_nodes',
    {
      title: 'Upsert nodes',
      description:
        'Patch a board without rewriting it: nodes and edges are merged by id, untouched nodes, edges and ' +
        'human_notes are kept, and remove_* deletes by id. Creates the board when missing. Every upserted node is ' +
        'stamped verified_at_commit = HEAD. Prefer this over sync_pipeline for mapping one entry or fixing stale nodes. ' +
        'The result lists anchors that do not resolve; fix them before relying on the node.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: boardId,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        view_mode: viewMode.optional(),
        parent_board_id: parentRef.optional(),
        parent_node_id: parentRef.optional(),
        nodes: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              kind: kind.optional(),
              layer: layer.optional(),
              short_title: shortTitle.optional(),
              planned: plannedFlag.optional(),
              anchors: anchorsSchema.optional(),
              module_path: modulePath.optional(),
              child_board_id: childBoardId.optional(),
              trigger: trigger.optional(),
              outcome: outcome.optional(),
              error_cases: errorCases.optional(),
              position: position.optional(),
              spec: spec.optional(),
            }),
          )
          .default([])
          .describe('Nodes to create or update. Omitted fields keep their existing values.'),
        edges: z.array(edgeSchema).default([]).describe('Edges to create or update (id defaults to "<source>-><target>").'),
        remove_node_ids: z.array(z.string().min(1)).default([]).describe('Nodes to delete, with their edges.'),
        remove_edge_ids: z.array(z.string().min(1)).default([]),
      },
    },
    (args) =>
      guarded(async () => {
        const ctx = await pinWritable(args.project_id);
        const head = await headOf(ctx);
        const ids = new Set<string>();
        for (const n of args.nodes) {
          if (ids.has(n.id)) throw new StoreError(`Duplicate node id "${n.id}".`);
          ids.add(n.id);
        }
        const result = await write(ctx, 'upsert_nodes', args.board_id, (boards, now) => {
          const existing = boards[args.board_id];
          const board: PipelineBoard = existing ?? {
            board_id: args.board_id,
            title: args.title ?? defaultBoardTitle(args.board_id),
            nodes: [],
            edges: [],
            updated_at: now,
          };
          if (args.title !== undefined) board.title = args.title;
          if (args.description !== undefined) board.description = args.description;
          if (args.view_mode !== undefined) board.view_mode = args.view_mode;
          if (args.parent_board_id !== undefined) board.parent_board_id = clearable(args.parent_board_id);
          if (args.parent_node_id !== undefined) board.parent_node_id = clearable(args.parent_node_id);

          const removeNodes = new Set(args.remove_node_ids);
          const removeEdges = new Set(args.remove_edge_ids);
          board.nodes = board.nodes.filter((n) => !removeNodes.has(n.id));
          board.edges = board.edges.filter(
            (e) => !removeEdges.has(e.id) && !removeNodes.has(e.source) && !removeNodes.has(e.target),
          );

          const created: PipelineNode[] = [];
          for (const input of args.nodes) {
            const prev = board.nodes.find((n) => n.id === input.id);
            const anchorPatch: Partial<ReturnType<typeof anchorFields>> = input.anchors !== undefined || input.module_path !== undefined
              ? anchorFields(input.anchors, input.module_path)
              : {};
            if (prev) {
              Object.assign(prev, defined({
                title: input.title,
                kind: input.kind,
                layer: input.layer === undefined ? undefined : clearable(input.layer),
                child_board_id: input.child_board_id === undefined ? undefined : clearable(input.child_board_id),
                trigger: input.trigger === undefined ? undefined : clearable(input.trigger),
                outcome: input.outcome === undefined ? undefined : clearable(input.outcome),
                error_cases: input.error_cases,
                position: input.position,
              }), anchorPatch);
              if (input.short_title !== undefined) prev.short_title = input.short_title;
              // planned: explicit value wins; otherwise attaching real anchors ends the blueprint state.
              if (input.planned === true) prev.planned = true;
              else if (input.planned === false || (anchorPatch.anchors && anchorPatch.anchors.length > 0)) delete prev.planned;
              if (input.spec) prev.spec = { ...prev.spec, ...defined(input.spec) };
              prev.verified_at_commit = head;
              prev.updated_at = now;
            } else {
              const node: PipelineNode = {
                id: input.id,
                title: input.title,
                ...(input.short_title ? { short_title: input.short_title } : {}),
                ...plannedFields(input.planned),
                kind: input.kind ?? 'module',
                layer: clearable(input.layer ?? null),
                ...anchorFields(input.anchors, input.module_path),
                child_board_id: clearable(input.child_board_id ?? null),
                trigger: clearable(input.trigger ?? null),
                outcome: clearable(input.outcome ?? null),
                error_cases: input.error_cases ?? [],
                status: 'done',
                position: input.position ?? { x: 0, y: 0 },
                spec: input.spec ?? {},
                detail: {},
                verified_at_commit: head,
                updated_at: now,
              };
              board.nodes.push(node);
              if (!input.position) created.push(node);
            }
          }

          const nodeIds = new Set(board.nodes.map((n) => n.id));
          for (const e of args.edges) {
            for (const end of [e.source, e.target]) {
              if (!nodeIds.has(end)) throw new StoreError(`Edge ${e.source} -> ${e.target} references unknown node "${end}".`);
            }
            const id = e.id ?? `${e.source}->${e.target}`;
            const edge = defined({ id, source: e.source, target: e.target, label: e.label, kind: e.kind }) as PipelineEdge;
            const i = board.edges.findIndex((x) => x.id === id);
            if (i >= 0) board.edges[i] = { ...board.edges[i], ...edge };
            else board.edges.push(edge);
          }

          // Lay out only the new nodes that came without a position; existing cards stay put.
          if (created.length > 0) {
            const pinned = board.nodes.filter((n) => !created.includes(n)).map((n) => ({ id: n.id, layer: n.layer, position: n.position }));
            const layout = autoLayout([...pinned, ...created.map((n) => ({ id: n.id, layer: n.layer }))], board.edges, board.view_mode);
            for (const n of created) n.position = layout.get(n.id) ?? n.position;
          }
          board.updated_at = now;
          boards[args.board_id] = board;
          return board.nodes.filter((n) => ids.has(n.id)).map((n) => n.id);
        });
        const touched = result.board.nodes.filter((n) => ids.has(n.id));
        return ok({
          project_id: ctx.id,
          board_id: result.board_id,
          head_commit: head,
          upserted: result.value,
          removed_node_ids: args.remove_node_ids,
          removed_edge_ids: args.remove_edge_ids,
          warnings: await anchorWarnings(ctx, touched),
          freshness: Object.fromEntries(touched.map((n) => [n.id, ctx.freshness.node_freshness[`${result.board_id}:${n.id}`]])),
        });
      }),
  );

  server.registerTool(
    'check_drift',
    {
      title: 'Check drift',
      description:
        'Zero-LLM drift report for the active project: which mapped nodes no longer match the code. ' +
        'stale = anchor files changed (uncommitted, or committed after the node was verified); ' +
        'missing = an anchor path, symbol or text no longer exists. Re-read those files and patch the nodes with upsert_nodes.',
      inputSchema: {
        project_id: projectId.optional(),
        board_id: z.string().min(1).optional().describe('Limit the report to one board.'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const ctx = await manager.contextFor(args.project_id);
        const f = await manager.refresh(ctx, true);
        const boards = ctx.store.boardsView();
        if (args.board_id) requireBoard(boards as Record<string, PipelineBoard>, args.board_id);
        const stale: unknown[] = [];
        const missing: unknown[] = [];
        let okCount = 0;
        let plannedCount = 0;
        for (const [key, fresh] of Object.entries(f.node_freshness)) {
          const sep = key.indexOf(':');
          const boardId = key.slice(0, sep);
          const nodeId = key.slice(sep + 1);
          if (args.board_id && boardId !== args.board_id) continue;
          const node = boards[boardId]?.nodes.find((n) => n.id === nodeId);
          const item = {
            board_id: boardId,
            node_id: nodeId,
            title: node?.title ?? nodeId,
            reason: fresh.reason,
            baseline_commit: fresh.baseline_commit ?? null,
            anchors: fresh.resolved_anchors.map((a) => ({ path: a.path, ...(a.symbol ? { symbol: a.symbol } : {}), ...(a.text ? { text: a.text } : {}), exists: a.exists, ...(a.issue ? { issue: a.issue } : {}) })),
          };
          if (fresh.state === 'stale') stale.push(item);
          else if (fresh.state === 'missing') missing.push(item);
          else if (fresh.state === 'ok') okCount += 1;
          else if (fresh.state === 'planned') plannedCount += 1;
        }
        return ok({
          project_id: ctx.id,
          project_name: ctx.name,
          project_dir: ctx.dir,
          head_commit: f.head_commit,
          stale_nodes: stale,
          missing_nodes: missing,
          ok_count: okCount,
          planned_count: plannedCount,
        });
      }),
  );

  server.registerPrompt(
    'map_entry_flow',
    {
      title: 'Map an entry into a behavior tree',
      description: 'Trace one real entry (route, event, command, page) through the code and record it as a verified tree board.',
      argsSchema: {
        entry_path: z.string().describe('Repo-relative file of the entry, e.g. "apps/server/src/routes/skills.ts".'),
        entry_label: z.string().describe('Entry label, e.g. "POST /skills/import-github/preview".'),
        board_id: z.string().optional().describe('Board id to write; defaults to a slug of the label.'),
      },
    },
    ({ entry_path, entry_label, board_id }) => {
      const ctx = manager.active();
      const target = board_id || `flow-${entry_label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'entry'}`;
      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text: [
                `Map the entry "${entry_label}" (${entry_path}) in project "${ctx.name}" (${ctx.dir ?? 'no local repository'}) into a Glasspipe behavior tree.`,
                '',
                'Steps:',
                `1. Read ${entry_path} and follow the code the entry calls. Read only what this flow needs.`,
                '2. One node per user-visible step or decision: kind "page" / "action" for what the user does, "branch" for a decision, "outcome" for a success result, "error" for each distinct failure.',
                '3. Every node needs anchors: [{ path, symbol? , text? }]. Use the exact function/constant name as symbol and the exact user-facing message as text. Never join paths with "+".',
                '4. For error nodes fill error_cases with the exact condition, code and message from the source, and set anchor_id to the anchor that raises it.',
                '5. Edges: kind "branch" for each outcome of a decision (label = the condition, e.g. "404 私有或不存在"), "flow" for the next step, "merge" where paths join. Do not chain parallel options as a sequence.',
                `6. Write it with upsert_nodes({ board_id: "${target}", view_mode: "tree", title: "${entry_label}", nodes, edges }).`,
                '7. If the result lists anchor warnings, fix those anchors and call upsert_nodes again for those nodes only.',
                '8. Finish with check_drift to confirm the new nodes are "ok".',
              ].join('\n'),
            },
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // V1.0: zero-labor mapping, blueprints and the AI request loop (docs/CONTRACT.md §3)
  // ---------------------------------------------------------------------------

  /** Who is calling, for claimed_by: the explicit agent argument, else the MCP clientInfo name. */
  const callerName = (agent: string | undefined): string =>
    agent?.trim() || server.server.getClientVersion()?.name || 'agent';

  server.registerTool(
    'get_cold_start_context',
    {
      title: 'Get cold-start context',
      description:
        'High-signal landmarks of the active project for drawing its map in one go: project info, HEAD, packages, ' +
        'discovered entries (HTTP routes, events, CLI/MCP tools, pages, scripts) with file:line, and user-facing ' +
        'error messages with their locations. Call this first instead of grepping the whole repository.',
      inputSchema: {
        project_id: projectId.optional(),
        max_entries: z.number().int().min(1).max(200).default(60),
        max_error_literals: z.number().int().min(0).max(200).default(40),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const ctx = await manager.contextFor(args.project_id);
        const cs = ctx.coldStart;
        const boards = ctx.store.boardsView();
        return ok({
          project_id: ctx.id,
          project_name: ctx.name,
          project_dir: ctx.dir,
          is_demo: ctx.isDemo,
          head_commit: ctx.freshness.head_commit,
          existing_boards: Object.values(boards).map((b) => ({ board_id: b.board_id, title: b.title, view_mode: b.view_mode ?? 'architecture', node_count: b.nodes.length })),
          scanned_at: cs?.scanned_at ?? null,
          file_count: cs?.file_count ?? 0,
          packages: cs?.packages ?? [],
          entries: (cs?.entries ?? []).slice(0, args.max_entries),
          error_literals: (cs?.error_literals ?? []).slice(0, args.max_error_literals),
          next_step: Object.keys(boards).length === 0
            ? 'No map yet. Draw the root "live" architecture board (6-10 modules) with sync_pipeline, then 1-3 tree boards with upsert_nodes, then check_drift.'
            : 'A map exists. Patch it with upsert_nodes instead of rewriting it; run check_drift afterwards.',
        });
      }),
  );

  server.registerTool(
    'list_requests',
    {
      title: 'List map requests',
      description:
        'Changes engineers marked on the Glasspipe map for an AI to do (newest first). ' +
        'States: open (waiting), claimed (an agent is on it), review (agent reported back, engineer checks), done.',
      inputSchema: { project_id: projectId.optional(), state: z.enum(AI_REQUEST_STATES).optional() },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const ctx = await manager.contextFor(args.project_id);
        return ok({ project_id: ctx.id, requests: ctx.requests.list(200, args.state) });
      }),
  );

  server.registerTool(
    'claim_request',
    {
      title: 'Claim a map request',
      description:
        'Atomically take one open request (the given id, or the oldest open one) so no other client works on it. ' +
        'Returns the instruction, the exact scope (one error message or the whole step), the node with its error cases ' +
        'and notes, and each code anchor with its resolved focus_line, match_lines and the other nodes sharing that code. ' +
        'Do the change, keep the map in sync with upsert_nodes, then call complete_request.',
      inputSchema: {
        project_id: projectId.optional(),
        request_id: z.string().min(1).optional().describe('e.g. "REQ-03". Omit to take the oldest open request.'),
        agent: z.string().min(1).max(80).optional().describe('Your name, e.g. "claude", "codex", "cursor". Defaults to the MCP client name.'),
      },
    },
    (args) =>
      guarded(async () => {
        const ctx = await pinWritable(args.project_id);
        const request = await ctx.requests.claim(args.request_id, callerName(args.agent), await headOf(ctx));
        manager.requestsChanged(ctx);
        const board = ctx.store.getBoard(request.board_id);
        const node = board?.nodes.find((n) => n.id === request.node_id);
        const fresh = ctx.freshness.node_freshness[`${request.board_id}:${request.node_id}`];
        const resolved = fresh?.resolved_anchors ?? [];
        const anchors = request.anchors.map((a) => {
          const r = resolved.find((x) => x.path === a.path && (x.symbol ?? '') === (a.symbol ?? '') && (x.text ?? '') === (a.text ?? ''));
          return {
            ...a,
            ...(r?.focus_line !== undefined ? { focus_line: r.focus_line } : {}),
            ...(r?.match_lines ? { match_lines: r.match_lines } : {}),
            ...(r?.shared_nodes ? { shared_nodes: r.shared_nodes } : {}),
            ...(r?.issue ? { issue: r.issue } : {}),
          };
        });
        // Identify the target error by its exact text, so reordering error_cases after the
        // request was made never points the agent at a sibling branch.
        const cases = node?.error_cases ?? [];
        const warnings: string[] = [];
        let errorCase = null as (typeof cases)[number] | null;
        if (request.target_message) {
          const same = cases.filter((c) => c.message === request.target_message);
          if (same.length === 1) errorCase = same[0];
          else if (same.length > 1) {
            errorCase = request.error_case_index !== null && cases[request.error_case_index]?.message === request.target_message ? cases[request.error_case_index] : same[0];
            warnings.push(`Several error cases on this node show "${request.target_message}"; the request targets the one whose condition is "${errorCase.condition}". Ask the engineer if unsure.`);
          } else if (request.error_case_index !== null) {
            warnings.push(`The target message "${request.target_message}" is no longer on this node (it may have been reworded or removed). Do not guess another branch: find where it went, or ask the engineer to re-mark it.`);
          }
        } else if (request.error_case_index !== null) {
          errorCase = cases[request.error_case_index] ?? null;
        }
        if (!node) warnings.push(`Node ${request.board_id}:${request.node_id} no longer exists on the map. Ask the engineer to re-mark the change.`);
        const shared = anchors.flatMap((a) => a.shared_nodes ?? []);
        const isPlanned = node?.planned === true || fresh?.state === 'planned';
        return ok({
          project_id: ctx.id,
          project_dir: ctx.dir,
          request,
          project: { project_id: ctx.id, project_name: ctx.name, project_dir: ctx.dir, head_commit: ctx.freshness.head_commit },
          base_commit: request.base_commit ?? null,
          scope: {
            label: request.scope_label,
            target_message: request.target_message ?? null,
            error_case: errorCase,
            board: board ? { board_id: board.board_id, title: board.title, view_mode: board.view_mode ?? 'architecture' } : null,
          },
          node: node ?? null,
          freshness: fresh ? { state: fresh.state, reason: fresh.reason ?? null } : null,
          anchors,
          warnings,
          guidance: [
            `Project: pass project_id "${ctx.id}" on every following call of this task (upsert_nodes, check_drift, complete_request). Work in ${ctx.dir ?? 'the project directory'}.`,
            `Instruction: ${request.instruction}`,
            request.target_message ? `Change only what produces "${request.target_message}"; keep other branches as they are.` : `Scope: ${request.scope_label}.`,
            shared.length > 0
              ? `This code is shared with: ${[...new Set(shared.map((s) => `${s.board_id}:${s.node_id} (${s.title})`))].join(', ')}. Check those still behave the same.`
              : 'No other mapped node shares this code.',
            isPlanned ? 'This is a planned blueprint node: implement it, then attach real anchors with upsert_nodes so it becomes "ok".' : 'After the change, update this node (anchors, error_cases, titles) with upsert_nodes if behavior moved.',
            `Finish with complete_request({ project_id: "${ctx.id}", request_id: "${request.id}", expected_revision: ${request.revision}, summary, files_changed }) describing what changed and where (file:line).`,
          ],
        });
      }),
  );

  server.registerTool(
    'complete_request',
    {
      title: 'Report a map request as done',
      description:
        'Report back on a claimed request: stores your summary and moves it to "review", so the engineer sees ' +
        '"AI 已改完回报 · 等你确认" on the map and either confirms (done) or sends it back (open).',
      inputSchema: {
        project_id: projectId.optional(),
        request_id: z.string().min(1),
        summary: z.string().min(1).max(4000).describe('What you changed and where (file:line), and anything left undone.'),
        files_changed: z.array(z.string().min(1).max(400)).max(200).optional().describe('Repo-relative files you changed, so the engineer can review their diffs.'),
        expected_revision: z.number().int().min(1).optional().describe('request.revision returned by claim_request; rejects the report if the request was sent back or reclaimed since.'),
      },
    },
    (args) =>
      guarded(async () => {
        const ctx = await pinWritable(args.project_id);
        const request = await ctx.requests.complete(args.request_id, args.summary.trim(), cleanFiles(args.files_changed), args.expected_revision);
        manager.requestsChanged(ctx);
        return ok({ project_id: ctx.id, request, next: 'Waiting for the engineer to confirm on the map.' });
      }),
  );

  const promptText = (lines: string[]) => ({
    messages: [{ role: 'user' as const, content: { type: 'text' as const, text: lines.join('\n') } }],
  });

  /** First board id from `base`, `base-2`, `base-3`… that no board uses yet. */
  const freeBoardId = (ctx: ProjectContext, base: string): string => {
    const taken = new Set(ctx.store.boardIds());
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  };
  /** ASCII slug of an idea; non-Latin ideas get a short stable hash so different ideas never collide. */
  const ideaSlug = (idea: string): string => {
    const ascii = idea.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (ascii.length >= 3) return ascii;
    let h = 0;
    for (const ch of idea) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
    return `${ascii ? `${ascii}-` : ''}${h.toString(36).slice(0, 6)}`;
  };
  const projectLine = (ctx: ProjectContext) =>
    `项目：${ctx.name}（${ctx.dir ?? '无本地目录'}），project_id "${ctx.id}"。本任务的每一次 Glasspipe 调用都带上 project_id: "${ctx.id}"，即使我在网页上切到了别的项目也不要改。`;

  server.registerPrompt(
    'map_project',
    {
      title: '画出这个项目的框架图',
      description: 'Draw the whole project map from existing code: a 6-10 module root architecture board plus 1-3 key interaction trees, self-checked. Patches an existing map instead of replacing it.',
      argsSchema: {
        focus: z.string().optional().describe('Optional area to emphasise, e.g. "上传与导入".'),
      },
    },
    ({ focus }) => {
      const ctx = manager.active();
      const existing = ctx.store.boardIds();
      const hasLive = existing.includes('live');
      return promptText([
        `用 Glasspipe 画出这个项目的整体框架和核心流程。${focus ? `重点：${focus}。` : ''}`,
        projectLine(ctx),
        '',
        '步骤：',
        `1. 先调用 get_cold_start_context({ project_id: "${ctx.id}" })，拿到入口、报错线索、包结构和已有画布；只读需要的文件，不要全仓 grep。`,
        hasLive
          ? `2. 根图 "live" 已经存在（共 ${existing.length} 张画布）。用 upsert_nodes 按 id 增量修改和补充，保留已有节点、备注和下钻关系；不要用 sync_pipeline 整张覆盖，除非我明确说「重画」。`
          : '2. 根图：用 sync_pipeline 写 board_id "live"（view_mode "architecture"），6–10 个业务模块。',
        '   - 标题用人话（「网页端」「API 网关」「业务服务」「对象存储」），short_title 不超过 8 个字；spec.responsibility 一句话。',
        '   - layer 表示从左到右的位置：入口/客户端 → 网关/路由 → 核心服务 → 存储/外部/部署。',
        '   - 边用动词短语做 label（「发请求」「转交」「读写记录」「存文件」），kind 用 call；部署关系用 deploy。',
        '   - 每个模块给真实的 anchors（path，必要时加 symbol）。不要把多个路径用 "+" 拼在一起。',
        `3. 交互树：挑 1–3 条最核心的用户或事件流程，各用 upsert_nodes 写一张 view_mode "tree" 的子图，并在根图对应模块上设 child_board_id。${existing.length ? `新子图的 board_id 不要与已有的重复（已有：${existing.slice(0, 20).join(', ')}）；模块已有 child_board_id 时不要替换，改为在那张子图里补节点。` : ''}`,
        '   - 结构：入口（page/action）→ 判断（branch）→ 成功（outcome）/ 每种报错（error，error_cases 写原文与状态码，anchor_id 指向抛出处）。',
        '   - 分叉边 kind "branch"，label 写条件（「私有或不存在」）；旁路或提前结束（「预览后修改链接 → 原预览失效」）用 kind "guard"。',
        '4. 最后调用 check_drift；有 missing 或 warnings 就修正 anchors 后只对这些节点再 upsert_nodes。',
        '5. 不修改任何业务源码。完成后用两三句话告诉我：根图有哪些模块，画了哪几条流程。',
      ]);
    },
  );

  server.registerPrompt(
    'design_blueprint',
    {
      title: '先和 AI 梳理框架蓝图',
      description: 'Plan a new project or feature as planned:true blueprint modules and branch trees before any code is written.',
      argsSchema: {
        idea: z.string().describe('What to build, e.g. "飞书审批机器人" or "GitHub 导入功能".'),
        board_id: z.string().optional().describe('Board to write; defaults to "live" for a new project, else a new id derived from the idea.'),
      },
    },
    ({ idea, board_id }) => {
      const ctx = manager.active();
      const hasMap = ctx.store.boardIds().length > 0;
      const target = board_id || (hasMap ? freeBoardId(ctx, `plan-${ideaSlug(idea)}`) : 'live');
      const clash = !!board_id && ctx.store.boardIds().includes(board_id);
      return promptText([
        `我想在 Glasspipe 里先梳理「${idea}」的框架和分支流程，先画蓝图，暂不写代码。`,
        projectLine(ctx),
        '',
        '请这样做：',
        '1. 先用 3–5 个问题和我确认：谁在用、入口是什么、成功是什么样、会有哪些失败。问题要具体，一次问完。',
        `2. 我回答后，用 upsert_nodes 写 board_id "${target}"：${hasMap ? '这是新功能，作为子图。在根图相关模块上挂接时，如果它已有 child_board_id，不要替换，改为在根图新增一个规划中的入口节点指向这张图。' : 'view_mode "architecture" 的根图，6–10 个模块。'}`,
        ...(clash ? [`   - 注意：board_id "${board_id}" 已经存在，只能按 id 增量补充，不要覆盖已有节点。`] : []),
        '   - 每个节点设 planned: true，不填 anchors（代码还不存在）。',
        '   - 模块写 spec.responsibility、inputs、outputs；边用动词短语。',
        '3. 再为最关键的 1–2 个流程各写一张 view_mode "tree" 的子图（planned: true，board_id 避开已有的）：入口 → 判断 → 成功 / 每种失败（error_cases 写好将来的提示原文）；旁路用 kind "guard"。',
        '4. 画完让我在地图上看并调整。不要生成业务代码，不要创建文件。',
        '5. 等我说开始实现，再逐个模块写代码；每完成一个，就用 upsert_nodes 给它补上真实 anchors（不传 planned），它会从「规划中」变成正常状态，然后跑 check_drift。',
      ]);
    },
  );

  server.registerPrompt(
    'glasspipe_next',
    {
      title: '处理我在地图上标的那处',
      description: 'Claim the next change marked on the Glasspipe map, do it, keep the map in sync and report back.',
      argsSchema: {
        request_id: z.string().optional().describe('A specific request such as "REQ-03"; omit for the oldest open one.'),
      },
    },
    ({ request_id }) => {
      const ctx = manager.active();
      const open = ctx.requests.list(200, 'open');
      const claimArgs = `{ project_id: "${ctx.id}"${request_id ? `, request_id: "${request_id}"` : ''} }`;
      return promptText([
        `处理我在 Glasspipe 地图上标记的修改（当前 ${open.length} 条待领取）。`,
        projectLine(ctx),
        '',
        `1. 调用 claim_request(${claimArgs}) 领取；如果提示已被别人领取或没有待办，告诉我并停下。返回里的 warnings 不为空时先告诉我，不要猜。`,
        '2. 严格按返回的 scope 改：target_message 只改那一条报错；shared_nodes 列出的其他节点行为必须保持不变。',
        '3. 先打开 anchors 的 focus_line 附近代码确认位置，再改；跑项目已有的测试或构建。',
        '4. 改完用 upsert_nodes 更新受影响的节点（anchors、error_cases、标题）；规划中的节点补上真实 anchors。然后跑 check_drift。这两步都带上同一个 project_id。',
        '5. 调用 complete_request({ project_id, request_id, expected_revision: request.revision, summary, files_changed })：summary 写清改了什么、在哪（file:line）、还有什么没做；files_changed 列出你改过的文件。',
        '6. 不要自己把请求标成 done，那由工程师在地图上确认。',
      ]);
    },
  );

  return server;
}
