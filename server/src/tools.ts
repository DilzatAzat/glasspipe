import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { autoLayout } from './layout.js';
import { defaultBoardTitle } from './seed.js';
import { summarizeChildBoard } from './rollup.js';
import { BoardStore, StoreError, type MutationResult } from './store.js';
import {
  BOARD_VIEW_MODES,
  NODE_KINDS,
  NODE_STATUSES,
  type HumanNote,
  type PipelineBoard,
  type PipelineEdge,
  type PipelineNode,
} from './types.js';

export type MutatingTool = 'sync_pipeline' | 'assign_task' | 'update_node' | 'log_detail';
export type BroadcastFn = (event: MutatingTool, result: MutationResult<unknown>) => void;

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
    }),
  )
  .describe('Error conditions with codes, exact messages and suggestions. [] clears them.');
const parentRef = z.string().nullable();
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

export function createMcpServer(store: BoardStore, broadcast: BroadcastFn): McpServer {
  const server = new McpServer({ name: 'agent-pipeline-board', version: '0.1.0' });

  async function write<T>(
    event: MutatingTool,
    id: string,
    mutator: (boards: Record<string, PipelineBoard>, now: string) => T,
  ): Promise<MutationResult<T>> {
    const result = await store.mutate(id, mutator);
    broadcast(event, result);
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
          .array(
            z.object({
              id: z.string().min(1).optional(),
              source: z.string().min(1),
              target: z.string().min(1),
              label: z.string().optional(),
            }),
          )
          .default([])
          .describe('Full edge list. Replaces all existing edges. Ids default to "<source>-><target>".'),
      },
    },
    (args) =>
      guarded(async () => {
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
          return defined({ id, source: e.source, target: e.target, label: e.label }) as PipelineEdge;
        });

        const result = await write('sync_pipeline', args.board_id, (boards, now) => {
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
            nodes: args.nodes.map((n) => ({
              // Notes are written by people; a re-sync that omits them must not erase them.
              ...notesFor(n.human_notes, existing, n.id),
              id: n.id,
              title: n.title,
              kind: n.kind ?? 'module',
              layer: clearable(n.layer ?? null),
              module_path: clearable(n.module_path ?? null),
              child_board_id: clearable(n.child_board_id ?? null),
              trigger: clearable(n.trigger ?? null),
              outcome: clearable(n.outcome ?? null),
              error_cases: n.error_cases ?? [],
              assignee: clearable(n.assignee ?? null),
              current_task: clearable(n.current_task ?? null),
              status: n.status ?? 'todo',
              position: positions.get(n.id)!,
              spec: n.spec ?? {},
              detail: n.detail ?? {},
              updated_at: now,
            })),
            edges,
            updated_at: now,
          };
        });
        return ok({ board_id: result.board_id, board: result.board });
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
        const result = await write('assign_task', args.board_id, (boards, now) => {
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
        const result = await write('update_node', args.board_id, (boards, now) => {
          const node = requireNode(requireBoard(boards, args.board_id), args.node_id);
          if (args.status !== undefined) node.status = args.status;
          if (args.assignee !== undefined) node.assignee = clearable(args.assignee);
          if (args.current_task !== undefined) node.current_task = clearable(args.current_task);
          if (args.layer !== undefined) node.layer = clearable(args.layer);
          if (args.module_path !== undefined) node.module_path = clearable(args.module_path);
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
        const result = await write('log_detail', args.board_id, (boards, now) => {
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
        const { boards } = store.snapshot();
        const board = requireBoard(boards, args.board_id);
        if (args.node_id === undefined) {
          return ok({ board_id: args.board_id, available_boards: Object.keys(boards), board });
        }
        const node = requireNode(board, args.node_id);
        const childSummary = node.child_board_id
          ? summarizeChildBoard(boards, board.board_id, node.child_board_id)
          : null;
        return ok({
          board_id: args.board_id,
          node,
          incoming_edges: board.edges.filter((e) => e.target === node.id),
          outgoing_edges: board.edges.filter((e) => e.source === node.id),
          ...(childSummary ? { child_board_summary: childSummary } : {}),
        });
      }),
  );

  return server;
}
