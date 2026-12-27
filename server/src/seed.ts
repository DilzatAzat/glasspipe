import { autoLayout, LAYOUT_X_GAP, LAYOUT_Y_GAP } from './layout.js';
import type { BoardDimension, BoardViewMode, NodeStatus, PipelineBoard, PipelineEdge, PipelineNode } from './types.js';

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
  dimension?: BoardDimension;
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
    ...(meta.dimension ? { dimension: meta.dimension } : {}),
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
    { dimension: 'architecture' },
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
    { view_mode: 'tree', dimension: 'architecture', parent_board_id: 'live', parent_node_id: 'canvas' },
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

/**
 * 用户全流程 (docs/CONTRACT.md §5): what a person does with Glasspipe, from the first action
 * to each visible result. Shows the three state effects and white-box traces.
 */
function journeyBoard(now: string): PipelineBoard {
  return board(
    'journey',
    'Glasspipe 怎么用',
    '从打开网页到看懂项目、让 AI 改代码的全部流程。',
    [
      {
        id: 'open-map',
        title: '打开项目地图',
        kind: 'page',
        status: 'done',
        trigger: '浏览器打开 localhost:5173',
        spec: { responsibility: '先看到「用户全流程」，一键切到「系统架构」' },
        anchors: [{ id: 'app', path: 'web/src/App.tsx' }],
      },
      {
        id: 'ask-map',
        title: '让 AI 画框架图',
        short_title: '让 AI 画图',
        kind: 'action',
        status: 'done',
        trigger: '在 AI 对话里说「用 Glasspipe 画出这个项目的整体框架和核心流程」',
        spec: { responsibility: 'AI 读代码，画出用户全流程和系统架构两张图' },
        child_board_id: 'journey-map-flow',
        anchors: [{ id: 'prompt', path: 'server/src/tools.ts', text: "'map_project'" }],
      },
      {
        id: 'search',
        title: '粘贴报错原文',
        short_title: '搜报错',
        kind: 'action',
        status: 'done',
        trigger: '按 ⌘K，粘贴用户看到的报错',
        spec: { responsibility: '直接跳到报错在流程里的位置和代码行' },
        anchors: [{ id: 'search-api', path: 'server/src/search.ts', symbol: 'search' }],
        trace: [
          { stage: '前端界面', title: '⌘K 打开搜索框，输入报错原文' },
          { stage: '接口路由', title: '请求全局搜索接口', detail: 'GET /api/search?q=…' },
          { stage: '核心服务', title: '在报错原文、节点标题和幕后步骤里找匹配', anchor_id: 'search-api' },
          { stage: '用户看到', title: '结果列表：原文 + 所在流程 + 文件行号' },
        ],
      },
      {
        id: 'mark-change',
        title: '在图上标一处修改',
        short_title: '标给 AI 改',
        kind: 'action',
        status: 'done',
        trigger: '点中一条报错，写一句要求，点「标记给 AI」',
        spec: { responsibility: '要求排进待办，任何接了 MCP 的 AI 都能领走' },
        anchors: [{ id: 'queue', path: 'server/src/requests.ts', symbol: 'RequestStore' }],
        trace: [
          { stage: '前端界面', title: '选范围（这一条报错 / 整个步骤）并写要求' },
          { stage: '接口路由', title: '新建修改请求', detail: 'POST /api/requests' },
          { stage: '数据存储', title: '写入本机待办队列，记下当时的代码版本', detail: '~/.glasspipe/projects/<id>/requests.json', anchor_id: 'queue' },
          { stage: '外部服务', title: 'AI 用 claim_request 领取，改完 complete_request 回报' },
          { stage: '用户看到', title: '图上亮起「AI 已改完回报 · 等你确认」' },
        ],
      },
      {
        id: 'logo-home',
        title: '点左上角 Logo',
        short_title: '点 Logo',
        kind: 'action',
        status: 'done',
        state_effect: 'return',
        return_target: '首页',
        spec: { responsibility: '无论在第几层，都回到项目地图首页' },
        anchors: [{ id: 'header', path: 'web/src/BoardHeader.tsx' }],
      },
      {
        id: 'toggle-list',
        title: '切换文字列表',
        kind: 'action',
        status: 'done',
        state_effect: 'inline',
        spec: { responsibility: '图形和文字列表原地切换，适合小屏和读屏' },
        anchors: [{ id: 'header-list', path: 'web/src/BoardHeader.tsx' }],
      },
      {
        id: 'demo-write',
        title: '在示例项目里提修改',
        short_title: '示例里提修改',
        kind: 'outcome',
        status: 'done',
        state_effect: 'silent',
        outcome: '示例只读，不会写入任何内容',
        spec: { responsibility: '切到自己的本地项目才能标修改' },
        anchors: [{ id: 'readonly', path: 'server/src/projects.ts', symbol: 'writableContext' }],
      },
    ],
    [
      { source: 'open-map', target: 'ask-map', label: '还没有图', kind: 'branch' },
      { source: 'open-map', target: 'search', label: '找一条报错', kind: 'branch' },
      { source: 'open-map', target: 'mark-change', label: '想改一处', kind: 'branch' },
      { source: 'open-map', target: 'logo-home', label: '迷路了', kind: 'guard' },
      { source: 'open-map', target: 'toggle-list', label: '换个看法', kind: 'guard' },
      { source: 'mark-change', target: 'demo-write', label: '当前是示例项目', kind: 'guard' },
    ],
    now,
    { view_mode: 'tree', dimension: 'journey' },
  );
}

/** Level 2 / 3 below "让 AI 画框架图": what happens after the sentence, and how it can fail. */
function journeyMapFlowBoard(now: string): PipelineBoard {
  return board(
    'journey-map-flow',
    '让 AI 画框架图',
    'AI 收到一句话之后，从读代码到图出现在网页上的过程。',
    [
      {
        id: 'say',
        title: '对 AI 说一句话',
        kind: 'action',
        status: 'done',
        trigger: '「用 Glasspipe 画出这个项目的整体框架和核心流程」',
        anchors: [{ id: 'prompt', path: 'server/src/tools.ts', text: "'map_project'" }],
      },
      {
        id: 'check-mcp',
        title: '检查 AI 是否连上 Glasspipe',
        short_title: '检查连接',
        kind: 'branch',
        status: 'done',
        anchors: [{ id: 'mcp', path: 'server/src/mcpHttp.ts', symbol: 'McpHttpHandler' }],
      },
      {
        id: 'map-drawn',
        title: '两张图出现在网页上',
        short_title: '图画好了',
        kind: 'outcome',
        status: 'done',
        outcome: '用户全流程和系统架构实时出现，不用刷新',
        anchors: [
          { id: 'cold', path: 'server/src/tools.ts', text: "'get_cold_start_context'" },
          { id: 'store', path: 'server/src/store.ts', symbol: 'BoardStore' },
          { id: 'ws', path: 'server/src/wsHub.ts', symbol: 'WsHub' },
        ],
        trace: [
          { stage: '外部服务', title: 'AI 先取项目入口与报错线索', detail: 'get_cold_start_context', anchor_id: 'cold' },
          { stage: '核心服务', title: 'AI 读关键文件，写两张图', detail: 'sync_pipeline / upsert_nodes' },
          { stage: '数据存储', title: '原子写入画布文件', detail: '~/.glasspipe/projects/<id>/boards.json', anchor_id: 'store' },
          { stage: '核心服务', title: '核对每张卡对得上代码', detail: 'check_drift' },
          { stage: '前端界面', title: 'WebSocket 推送 board_updated，网页实时更新', anchor_id: 'ws' },
        ],
      },
      {
        id: 'not-connected',
        title: 'AI 没连上 Glasspipe',
        short_title: '没连上',
        kind: 'error',
        status: 'done',
        error_cases: [
          {
            condition: 'AI 工具里没有 glasspipe MCP',
            message: '找不到 glasspipe 工具',
            suggestion: '运行 claude mcp add --transport http glasspipe http://localhost:3100/mcp',
          },
        ],
        anchors: [{ id: 'welcome', path: 'web/src/Welcome.tsx' }],
      },
      {
        id: 'demo-readonly',
        title: '当前是示例项目',
        short_title: '示例只读',
        kind: 'error',
        status: 'done',
        error_cases: [
          {
            condition: '在内置示例上写图',
            code: '403',
            message: 'Demo project is read-only',
            suggestion: '在左上角切到你的本地项目',
            anchor_id: 'readonly',
          },
        ],
        anchors: [{ id: 'readonly', path: 'server/src/projects.ts', text: 'Demo project is read-only' }],
      },
    ],
    [
      { source: 'say', target: 'check-mcp', label: 'AI 收到' },
      { source: 'check-mcp', target: 'map-drawn', label: '已连接', kind: 'branch' },
      { source: 'check-mcp', target: 'not-connected', label: '未连接', kind: 'branch' },
      { source: 'check-mcp', target: 'demo-readonly', label: '项目是示例', kind: 'branch' },
    ],
    now,
    { view_mode: 'tree', dimension: 'journey', parent_board_id: 'journey', parent_node_id: 'ask-map' },
  );
}

/** Boards written on first boot so the UI has something to show. */
export function createSeedBoards(now: string): Record<string, PipelineBoard> {
  return {
    journey: journeyBoard(now),
    'journey-map-flow': journeyMapFlowBoard(now),
    live: liveBoard(now),
    'live-canvas-flow': canvasFlowBoard(now),
    'ref-rag-agent': ragReferenceBoard(now),
  };
}
