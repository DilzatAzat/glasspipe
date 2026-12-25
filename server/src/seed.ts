import { autoLayout } from './layout.js';
import type { NodeStatus, PipelineBoard, PipelineEdge, PipelineNode } from './types.js';

export function defaultBoardTitle(boardId: string): string {
  return boardId === 'live' ? 'Live Architecture' : boardId;
}

type SeedNode = Omit<PipelineNode, 'position' | 'updated_at' | 'detail' | 'status' | 'assignee' | 'current_task'> &
  Partial<Pick<PipelineNode, 'position' | 'detail' | 'status' | 'assignee' | 'current_task'>>;

function board(
  board_id: string,
  title: string,
  description: string,
  nodes: SeedNode[],
  edges: Omit<PipelineEdge, 'id'>[],
  now: string,
): PipelineBoard {
  const positions = autoLayout(nodes, edges);
  return {
    board_id,
    title,
    description,
    updated_at: now,
    nodes: nodes.map((n) => ({
      ...n,
      assignee: n.assignee ?? null,
      current_task: n.current_task ?? null,
      status: n.status ?? ('todo' satisfies NodeStatus),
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
        position: { x: 0, y: 0 },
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
        status: 'blocked',
        assignee: 'codex',
        current_task: 'Rendering layer columns and the agent takeover bar on module cards',
        position: { x: 0, y: 190 },
        spec: {
          responsibility: 'Render boards as layered module cards and apply live updates',
          inputs: ['WS snapshot', 'WS board_updated'],
          outputs: ['Architecture canvas', 'Module inspector'],
        },
        detail: {
          summary: 'Layer columns render; takeover bar styling in progress.',
          files_changed: ['web/src/PipelineCanvas.tsx', 'web/src/NodeDrawer.tsx'],
          blocker: 'Cards overlap when a module title wraps to three lines',
        },
      },
      {
        id: 'mcp-router',
        title: 'MCP Protocol Router',
        layer: 'Gateway / Protocol',
        module_path: 'server/src/mcpHttp.ts',
        status: 'done',
        position: { x: 340, y: 0 },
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
        position: { x: 680, y: 0 },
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
        position: { x: 1020, y: 0 },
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
        position: { x: 1020, y: 190 },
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
        position: { x: 1020, y: 380 },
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
  return { live: liveBoard(now), 'ref-rag-agent': ragReferenceBoard(now) };
}
