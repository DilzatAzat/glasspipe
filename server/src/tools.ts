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
import {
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
const edgeKind = z.enum(EDGE_KINDS).describe('flow / branch / merge (tree boards), call / contains / deploy (architecture).');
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
  const pinWritable = (): ProjectContext => manager.writableContext(manager.active());

  /** Writes to the pinned ctx, then derives freshness and broadcasts in the project's queue. */
  async function write<T>(
    ctx: ProjectContext,
    event: MutatingTool,
    id: string,
    mutator: (boards: Record<string, PipelineBoard>, now: string) => T,
  ): Promise<MutationResult<T>> {
    const result = await ctx.store.mutate(id, mutator);
    await manager.commit(event, ctx, result);
    return result;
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
        const ctx = pinWritable();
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
        board_id: boardId,
        node_id: nodeId,
        assignee: z.string().min(1).describe('Agent taking over the module, e.g. "claude" or "codex".'),
        current_task: z.string().optional().describe('What the agent is about to do in this module. Omit to keep the current value.'),
        spec: spec.optional().describe('Fields merged into the module spec; omitted fields are kept.'),
      },
    },
    (args) =>
      guarded(async () => {
        const result = await write(pinWritable(), 'assign_task', args.board_id, (boards, now) => {
          const node = requireNode(requireBoard(boards, args.board_id), args.node_id);
          node.assignee = args.assignee;
          if (args.current_task !== undefined) node.current_task = clearable(args.current_task);
          if (args.spec) node.spec = { ...node.spec, ...defined(args.spec) };
          node.updated_at = now;
          return node;
        });
        return ok({ board_id: result.board_id, node: result.value });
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
        const result = await write(pinWritable(), 'update_node', args.board_id, (boards, now) => {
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
        return ok({ board_id: result.board_id, node: result.value });
      }),
  );

  server.registerTool(
    'log_detail',
    {
      title: 'Log detail',
      description:
        'Merge work details into a node: summary, files_changed, blocker. Pass blocker as "" or null to clear it.',
      inputSchema: {
        board_id: boardId,
        node_id: nodeId,
        summary: z.string().optional(),
        files_changed: z.array(z.string()).optional(),
        blocker: z.string().nullable().optional(),
      },
    },
    (args) =>
      guarded(async () => {
        const result = await write(pinWritable(), 'log_detail', args.board_id, (boards, now) => {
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
        return ok({ board_id: result.board_id, node: result.value });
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
        board_id: boardId,
        node_id: z.string().min(1).optional().describe('Optional node to focus on.'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(() => {
        const ctx = manager.active();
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
        const ctx = pinWritable();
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
            const anchorPatch = input.anchors !== undefined || input.module_path !== undefined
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
              if (input.spec) prev.spec = { ...prev.spec, ...defined(input.spec) };
              prev.verified_at_commit = head;
              prev.updated_at = now;
            } else {
              const node: PipelineNode = {
                id: input.id,
                title: input.title,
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
        board_id: z.string().min(1).optional().describe('Limit the report to one board.'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const ctx = manager.active();
        const f = await manager.refresh(ctx, true);
        const boards = ctx.store.boardsView();
        if (args.board_id) requireBoard(boards as Record<string, PipelineBoard>, args.board_id);
        const stale: unknown[] = [];
        const missing: unknown[] = [];
        let okCount = 0;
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
        }
        return ok({
          project_name: ctx.name,
          project_dir: ctx.dir,
          head_commit: f.head_commit,
          stale_nodes: stale,
          missing_nodes: missing,
          ok_count: okCount,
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

  return server;
}
