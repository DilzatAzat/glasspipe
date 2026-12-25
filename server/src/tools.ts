import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { autoLayout } from './layout.js';
import { defaultBoardTitle } from './seed.js';
import { BoardStore, StoreError, type MutationResult } from './store.js';
import { NODE_STATUSES, type PipelineBoard, type PipelineEdge, type PipelineNode } from './types.js';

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
        "Create or replace a board's architecture: modules (nodes) and data-flow edges. " +
        'Missing status defaults to "todo", missing spec/detail to {}. Nodes without a position are laid out ' +
        'left to right: one column per layer (first-seen order) when layers are given, otherwise by dependency depth.',
      inputSchema: {
        board_id: boardId,
        title: z.string().min(1).optional().describe('Display title. Keeps the existing title if omitted.'),
        description: z.string().optional().describe('Short summary of the system. Keeps the existing one if omitted.'),
        nodes: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              layer: layer.optional(),
              module_path: modulePath.optional(),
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
        const positions = autoLayout(args.nodes, edges);

        const result = await write('sync_pipeline', args.board_id, (boards, now) => {
          const existing = boards[args.board_id];
          const description = args.description ?? existing?.description;
          boards[args.board_id] = {
            board_id: args.board_id,
            title: args.title ?? existing?.title ?? defaultBoardTitle(args.board_id),
            ...(description !== undefined ? { description } : {}),
            nodes: args.nodes.map((n) => ({
              id: n.id,
              title: n.title,
              layer: clearable(n.layer ?? null),
              module_path: clearable(n.module_path ?? null),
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
        'Update live takeover state or architecture metadata on a module. ' +
        'assignee: null releases the module; current_task "" or null clears the task.',
      inputSchema: {
        board_id: boardId,
        node_id: nodeId,
        status: status.optional(),
        assignee: z.string().nullable().optional().describe('Agent working on the module; null releases it.'),
        current_task: currentTask.optional(),
        layer: layer.optional(),
        module_path: modulePath.optional(),
      },
    },
    (args) =>
      guarded(async () => {
        const fields = ['status', 'assignee', 'current_task', 'layer', 'module_path'] as const;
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
        'with node_id returns that node plus its incoming and outgoing edges.',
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
        return ok({
          board_id: args.board_id,
          node,
          incoming_edges: board.edges.filter((e) => e.target === node.id),
          outgoing_edges: board.edges.filter((e) => e.source === node.id),
        });
      }),
  );

  return server;
}
