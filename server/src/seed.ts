import { autoLayout, LAYOUT_X_GAP, LAYOUT_Y_GAP } from './layout.js';
import type { BoardViewMode, NodeStatus, PipelineBoard, PipelineEdge, PipelineNode } from './types.js';

/** Grid cell in the architecture layout, so pinned seed cards follow the spacing constants. */
function at(col: number, row: number): { x: number; y: number } {
  return { x: col * LAYOUT_X_GAP, y: row * LAYOUT_Y_GAP };
}

export function defaultBoardTitle(boardId: string): string {
  return boardId === 'live' ? 'Live Architecture' : boardId;
}

type Defaulted = 'position' | 'spec' | 'detail' | 'status' | 'assignee' | 'current_task';
type SeedNode = Omit<PipelineNode, Defaulted | 'updated_at'> & Partial<Pick<PipelineNode, Defaulted>>;

interface BoardMeta {
  view_mode?: BoardViewMode;
  parent_board_id?: string;
  parent_node_id?: string;
}

function board(
  board_id: string,
  title: string,
  description: string,
  nodes: SeedNode[],
  edges: Omit<PipelineEdge, 'id'>[],
  now: string,
  meta: BoardMeta = {},
): PipelineBoard {
  const view_mode = meta.view_mode ?? 'architecture';
  const positions = autoLayout(nodes, edges, view_mode);
  return {
    board_id,
    title,
    description,
    view_mode,
    parent_board_id: meta.parent_board_id ?? null,
    parent_node_id: meta.parent_node_id ?? null,
    updated_at: now,
    // Same defaults sync_pipeline applies, so seeded and synced nodes have one shape.
    nodes: nodes.map((n) => ({
      ...n,
      kind: n.kind ?? 'module',
      layer: n.layer ?? null,
      module_path: n.module_path ?? null,
      child_board_id: n.child_board_id ?? null,
      trigger: n.trigger ?? null,
      outcome: n.outcome ?? null,
      error_cases: n.error_cases ?? [],
      assignee: n.assignee ?? null,
      current_task: n.current_task ?? null,
      status: n.status ?? ('todo' satisfies NodeStatus),
      spec: n.spec ?? {},
      detail: n.detail ?? {},
      position: positions.get(n.id)!,
      updated_at: now,
    })),
    edges: edges.map((e) => ({ id: `${e.source}->${e.target}`, ...e })),
  };
}

/**
 * Glasspipe's own architecture in four layers. The top lane is the write path
 * (agent -> MCP -> tools -> disk); the bottom lane is the push path back to the browser.
 * claude is building the tool engine, codex is stuck on the canvas; the rest are idle.
 */
function liveBoard(now: string): PipelineBoard {
  return board(
    'live',
    defaultBoardTitle('live'),
    'Glasspipe: agents write board state over MCP; it is persisted to JSON and pushed to the canvas over WebSocket.',
    [
      {
        id: 'agent-clients',
        title: 'Agent MCP Clients',
        layer: 'Client / UI',
        module_path: '.mcp.json',
        status: 'todo',
        position: at(0, 0),
        spec: {
          responsibility: 'Connect Claude Code, Codex and other MCP clients to the board server',
          inputs: ['MCP client config (type: http)'],
          outputs: ['JSON-RPC requests to /mcp'],
        },
      },
      {
        id: 'canvas',
        title: 'Live Canvas UI',
        layer: 'Client / UI',
        module_path: 'web/src/PipelineCanvas.tsx',
        child_board_id: 'live-canvas-flow',
        status: 'blocked',
        assignee: 'codex',
        current_task: 'Wiring the drill-down button to open child boards',
        position: at(0, 1),
        spec: {
          responsibility: 'Render boards as layered module cards and apply live updates',
          inputs: ['WS snapshot', 'WS board_updated'],
          outputs: ['Architecture canvas', 'Module inspector'],
        },
        detail: {
          summary: 'Layer columns and takeover bar render; drill-down is next. See the inner flow for details.',
          files_changed: ['web/src/PipelineCanvas.tsx', 'web/src/NodeDrawer.tsx'],
          blocker: 'Breadcrumb loses its trail after a WS snapshot replaces the boards map',
        },
      },
      {
        id: 'mcp-router',
        title: 'MCP Protocol Router',
        layer: 'Gateway / Protocol',
        module_path: 'server/src/mcpHttp.ts',
        status: 'done',
        position: at(1, 0),
        spec: {
          responsibility: 'Serve MCP Streamable HTTP with sessions and a stateless fallback',
          inputs: ['JSON-RPC / HTTP'],
          outputs: ['tools/call dispatch'],
        },
        detail: { summary: 'Stale session ids fall back to stateless handling, so restarts are transparent.', files_changed: ['server/src/mcpHttp.ts'] },
      },
      {
        id: 'tool-engine',
        title: 'Pipeline Tool Engine',
        layer: 'Core Engine',
        module_path: 'server/src/tools.ts',
        status: 'in_progress',
        assignee: 'claude',
        current_task: 'Adding layer / module_path / current_task to the MCP tool schemas',
        position: at(2, 0),
        spec: {
          responsibility: 'Validate tool input and apply board mutations',
          inputs: ['tools/call'],
          outputs: ['Board mutations', 'board_updated events'],
        },
        detail: {
          summary: 'sync_pipeline and update_node accept the V0.2 fields.',
          files_changed: ['server/src/tools.ts', 'server/src/layout.ts'],
          blocker: null,
        },
      },
      {
        id: 'board-store',
        title: 'Board Store',
        layer: 'Storage & Events',
        module_path: 'server/src/store.ts',
        status: 'done',
        position: at(3, 0),
        spec: {
          responsibility: 'Serialize writes behind a mutex and persist boards atomically',
          inputs: ['Board mutations'],
          outputs: ['.pipeline/boards.json'],
        },
        detail: { summary: 'tmp file + rename; corrupt files are backed up and reseeded.', files_changed: ['server/src/store.ts'] },
      },
      {
        id: 'ws-hub',
        title: 'WebSocket Hub',
        layer: 'Storage & Events',
        module_path: 'server/src/wsHub.ts',
        status: 'done',
        position: at(3, 1),
        spec: {
          responsibility: 'Send a snapshot on connect and fan out board_updated events',
          inputs: ['Committed board mutations'],
          outputs: ['WS snapshot', 'WS board_updated'],
        },
        detail: { summary: 'Heartbeat drops dead peers every 30 s.', files_changed: ['server/src/wsHub.ts'] },
      },
    ],
    [
      { source: 'agent-clients', target: 'mcp-router', label: 'JSON-RPC / HTTP' },
      { source: 'mcp-router', target: 'tool-engine', label: 'tools/call' },
      { source: 'tool-engine', target: 'board-store', label: 'Atomic JSON I/O' },
      { source: 'tool-engine', target: 'ws-hub', label: 'WS Broadcast' },
      { source: 'canvas', target: 'ws-hub', label: 'WS subscribe' },
    ],
    now,
  );
}

/**
 * Behavior tree behind the "Live Canvas UI" module: what happens when a user drills into
 * a module. codex is stuck on one branch, so the blocker bubbles up to the live board.
 */
function canvasFlowBoard(now: string): PipelineBoard {
  return board(
    'live-canvas-flow',
    'Live Canvas UI › Drill-down flow',
    'User journey for opening a module\'s inner board, including how live updates and errors are handled.',
    [
      {
        id: 'page-canvas',
        title: 'Architecture canvas',
        kind: 'page',
        module_path: 'web/src/PipelineCanvas.tsx',
        status: 'done',
        trigger: 'User opens http://localhost:5173 or selects a board tab',
        outcome: 'Module cards render in layer columns with live agent bars',
        spec: { responsibility: 'Entry page for every board' },
      },
      {
        id: 'act-drill',
        title: 'Click "展开内部 ↗" on a card',
        kind: 'action',
        module_path: 'web/src/PipelineCanvas.tsx',
        status: 'in_progress',
        trigger: 'Click the drill-down button, or double-click a card that has child_board_id',
        spec: { responsibility: 'Navigate one level down the board hierarchy' },
      },
      {
        id: 'br-child-exists',
        title: 'Child board exists in store?',
        kind: 'branch',
        status: 'done',
        trigger: 'boards[node.child_board_id] lookup',
        spec: { responsibility: 'Guard against dangling drill-down links' },
      },
      {
        id: 'out-subboard',
        title: 'Sub-board opens with breadcrumb',
        kind: 'outcome',
        module_path: 'web/src/BoardHeader.tsx',
        status: 'done',
        outcome: 'Canvas switches to the child board; breadcrumb shows every ancestor plus "← 返回上一层"',
      },
      {
        id: 'err-missing-child',
        title: 'Dangling child_board_id',
        kind: 'error',
        status: 'done',
        error_cases: [
          {
            condition: 'node.child_board_id points to a board that is not in the store',
            code: 'CHILD_BOARD_MISSING',
            message: '子画布不存在或已被删除',
            suggestion: 'Ask the agent to sync_pipeline the child board, or clear child_board_id with update_node',
          },
        ],
      },
      {
        id: 'act-live-update',
        title: 'Receive board_updated while drilled in',
        kind: 'action',
        module_path: 'web/src/useBoards.ts',
        status: 'blocked',
        assignee: 'codex',
        current_task: 'Keeping the breadcrumb trail stable across WS snapshots',
        trigger: 'WS message { type: "board_updated" } or a reconnect snapshot',
        detail: {
          summary: 'Updates re-render the current sub-board correctly.',
          files_changed: ['web/src/useBoards.ts'],
          blocker: 'Breadcrumb loses its trail after a WS snapshot replaces the boards map',
        },
      },
      {
        id: 'br-board-still-there',
        title: 'Current board still exists?',
        kind: 'branch',
        status: 'todo',
        trigger: 'Check boards[currentBoardId] after each update',
      },
      {
        id: 'out-rerender',
        title: 'Cards update in place',
        kind: 'outcome',
        status: 'done',
        outcome: 'Changed cards animate; viewport and breadcrumb stay where they were',
      },
      {
        id: 'err-board-removed',
        title: 'Board removed while viewing',
        kind: 'error',
        status: 'todo',
        error_cases: [
          {
            condition: 'The board being viewed disappears from a snapshot',
            code: 'BOARD_GONE',
            message: '当前画布已被移除，已返回上一层',
            suggestion: 'Navigate to the nearest ancestor that still exists',
          },
          {
            condition: 'WebSocket closes and reconnect attempts keep failing',
            code: 'WS_OFFLINE',
            message: '实时连接已断开，正在重连…',
            suggestion: 'Check that the server on port 3100 is running',
          },
        ],
      },
    ],
    [
      { source: 'page-canvas', target: 'act-drill', label: 'click' },
      { source: 'page-canvas', target: 'act-live-update', label: 'WS push' },
      { source: 'act-drill', target: 'br-child-exists' },
      { source: 'br-child-exists', target: 'out-subboard', label: 'yes' },
      { source: 'br-child-exists', target: 'err-missing-child', label: 'no' },
      { source: 'act-live-update', target: 'br-board-still-there' },
      { source: 'br-board-still-there', target: 'out-rerender', label: 'yes' },
      { source: 'br-board-still-there', target: 'err-board-removed', label: 'no' },
    ],
    now,
    { view_mode: 'tree', parent_board_id: 'live', parent_node_id: 'canvas' },
  );
}

/** Generic retrieval-augmented agent stack, used to compare against the live project. */
function ragReferenceBoard(now: string): PipelineBoard {
  return board(
    'ref-rag-agent',
    'Ref: RAG Agent System',
    'Reference layout of a typical open-source RAG agent: route the query, retrieve and call tools, then synthesize a cited answer.',
    [
      {
        id: 'query-ingress',
        title: 'Query Ingress',
        layer: 'Ingress',
        module_path: 'app/api/chat.py',
        status: 'done',
        spec: {
          responsibility: 'Accept chat requests, attach session history and auth context',
          inputs: ['HTTP / SSE chat request'],
          outputs: ['Normalized query'],
        },
      },
      {
        id: 'intent-router',
        title: 'Intent Router',
        layer: 'Orchestration',
        module_path: 'app/agent/router.py',
        status: 'done',
        spec: {
          responsibility: 'Classify intent and plan retrieval vs. tool use',
          inputs: ['Normalized query'],
          outputs: ['Retrieval plan', 'Tool calls'],
        },
      },
      {
        id: 'hybrid-retriever',
        title: 'Hybrid Retriever',
        layer: 'Retrieval & Tools',
        module_path: 'app/retrieval/hybrid.py',
        status: 'done',
        spec: {
          responsibility: 'Combine BM25 and dense vector search, then rerank',
          inputs: ['Retrieval plan'],
          outputs: ['Ranked chunks with citations'],
        },
      },
      {
        id: 'tool-sandbox',
        title: 'Tool Sandbox',
        layer: 'Retrieval & Tools',
        module_path: 'app/tools/sandbox.py',
        status: 'done',
        spec: {
          responsibility: 'Run tool calls in an isolated, time-limited executor',
          inputs: ['Tool calls (JSON schema)'],
          outputs: ['Tool results'],
        },
      },
      {
        id: 'vector-graph-store',
        title: 'Vector & Graph Store',
        layer: 'Knowledge Store',
        module_path: 'app/store/',
        status: 'done',
        // Below the main lane so retriever -> synthesizer does not cross this card.
        position: at(3, 2),
        spec: {
          responsibility: 'Hold embeddings and the entity graph built at ingest time',
          inputs: ['ANN queries', 'Graph traversals'],
          outputs: ['Candidate chunks', 'Related entities'],
        },
      },
      {
        id: 'response-synthesizer',
        title: 'Response Synthesizer',
        layer: 'Synthesis',
        module_path: 'app/agent/synthesize.py',
        status: 'done',
        spec: {
          responsibility: 'Ground the LLM answer in retrieved context and cite sources',
          inputs: ['Ranked chunks', 'Tool results'],
          outputs: ['Streamed answer with citations'],
        },
      },
    ],
    [
      { source: 'query-ingress', target: 'intent-router', label: 'normalized query' },
      { source: 'intent-router', target: 'hybrid-retriever', label: 'retrieval plan' },
      { source: 'intent-router', target: 'tool-sandbox', label: 'tool call (JSON schema)' },
      { source: 'hybrid-retriever', target: 'vector-graph-store', label: 'ANN + graph traversal' },
      { source: 'hybrid-retriever', target: 'response-synthesizer', label: 'ranked chunks' },
      { source: 'tool-sandbox', target: 'response-synthesizer', label: 'tool results' },
    ],
    now,
  );
}

/** Boards written on first boot so the UI has something to show. */
export function createSeedBoards(now: string): Record<string, PipelineBoard> {
  return {
    live: liveBoard(now),
    'live-canvas-flow': canvasFlowBoard(now),
    'ref-rag-agent': ragReferenceBoard(now),
  };
}
