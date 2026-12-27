import { autoLayout, LAYOUT_X_GAP, LAYOUT_Y_GAP } from './layout.js';
import type { BoardDimension, BoardViewMode, HarnessRun, NodeStatus, PipelineBoard, PipelineEdge, PipelineNode, RunSpan } from './types.js';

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
 * 系统架构 of Glasspipe itself: the browser and AI clients on the left, the server in the
 * middle, local storage and the repository on the right.
 */
function liveBoard(now: string): PipelineBoard {
  return board(
    'live',
    'Glasspipe 是怎么工作的',
    'AI 通过 MCP 写地图和工作记录，服务端存在本机，再通过 WebSocket 实时推到网页。',
    [
      {
        id: 'canvas',
        title: '网页端',
        layer: '入口',
        child_board_id: 'live-canvas-flow',
        status: 'done',
        position: at(0, 0),
        anchors: [{ id: 'app', path: 'web/src/App.tsx' }],
        spec: { responsibility: '显示用户全流程、系统架构和工作白盒，在图上标修改', inputs: ['WS 推送'], outputs: ['REST 请求'] },
      },
      {
        id: 'agent-clients',
        title: 'AI 工具',
        short_title: 'AI 工具',
        layer: '入口',
        status: 'done',
        position: at(0, 1),
        spec: { responsibility: 'Claude Code、Codex、Cursor 等通过 MCP 读写地图' },
      },
      {
        id: 'http-api',
        title: 'HTTP / WS 接口',
        short_title: '接口',
        layer: '接口',
        status: 'done',
        position: at(1, 0),
        anchors: [{ id: 'index', path: 'server/src/index.ts' }, { id: 'ws', path: 'server/src/wsHub.ts', symbol: 'WsHub' }],
        spec: { responsibility: 'REST 接口、WebSocket 推送，每个请求固定在一个项目上' },
      },
      {
        id: 'mcp-tools',
        title: 'MCP 工具',
        layer: '接口',
        status: 'done',
        position: at(1, 1),
        anchors: [{ id: 'tools', path: 'server/src/tools.ts' }, { id: 'mcp', path: 'server/src/mcpHttp.ts', symbol: 'McpHttpHandler' }],
        spec: { responsibility: '画图、领单回报、上报工作记录' },
      },
      {
        id: 'projects',
        title: '项目管理',
        layer: '核心服务',
        status: 'done',
        position: at(2, 0),
        anchors: [{ id: 'projects', path: 'server/src/projects.ts', symbol: 'ProjectManager' }],
        spec: { responsibility: '多项目切换、代码核对、汇总工作阶段' },
      },
      {
        id: 'watcher',
        title: '本机工作采集',
        short_title: '工作采集',
        layer: '核心服务',
        status: 'done',
        position: at(2, 1),
        anchors: [{ id: 'watcher', path: 'server/src/watcher.ts' }, { id: 'sessions', path: 'server/src/sessions.ts' }],
        spec: { responsibility: '读取本机 AI 会话、git 改动，点亮正在改的模块' },
      },
      {
        id: 'storage',
        title: '本机存储',
        layer: '存储',
        status: 'done',
        position: at(3, 0),
        anchors: [{ id: 'store', path: 'server/src/store.ts', symbol: 'BoardStore' }],
        spec: { responsibility: '地图、待办、工作记录存在 ~/.glasspipe，不写进你的仓库' },
      },
    ],
    [
      { source: 'canvas', target: 'http-api', label: '发请求' },
      { source: 'agent-clients', target: 'mcp-tools', label: '调用工具' },
      { source: 'http-api', target: 'projects', label: '转交' },
      { source: 'mcp-tools', target: 'projects', label: '转交' },
      { source: 'watcher', target: 'projects', label: '上报活动' },
      { source: 'projects', target: 'storage', label: '读写记录' },
    ],
    now,
    { dimension: 'architecture' },
  );
}

/** Below 网页端: opening a module and what live updates do while you look at it. */
function canvasFlowBoard(now: string): PipelineBoard {
  return board(
    'live-canvas-flow',
    '网页端 · 打开模块',
    '点开一个模块后，网页怎样展开它，以及实时更新时会发生什么。',
    [
      {
        id: 'page-canvas',
        title: '项目地图',
        kind: 'page',
        status: 'done',
        trigger: '打开 localhost:5173',
        spec: { responsibility: '全宽地图，点模块展开' },
        anchors: [{ id: 'map', path: 'web/src/MapView.tsx' }],
      },
      {
        id: 'act-drill',
        title: '点有箭头的模块卡片',
        short_title: '点模块卡片',
        kind: 'action',
        status: 'done',
        spec: { responsibility: '卡片右侧的箭头和数字表示内部流程有几个入口，点整张卡片进入' },
        anchors: [{ id: 'app', path: 'web/src/App.tsx' }],
      },
      {
        id: 'br-child-exists',
        title: '内部流程图存在吗',
        short_title: '检查子图',
        kind: 'branch',
        status: 'done',
      },
      {
        id: 'out-subboard',
        title: '展开内部流程',
        kind: 'outcome',
        status: 'done',
        outcome: '显示子图，面包屑记录来路',
      },
      {
        id: 'err-missing-child',
        title: '子图已被删除',
        kind: 'error',
        status: 'done',
        error_cases: [{ condition: 'child_board_id 指向的画布不存在', message: '这个模块的内部流程还没画', suggestion: '让 AI 用 upsert_nodes 补画' }],
      },
      {
        id: 'act-live-update',
        title: '收到实时更新',
        kind: 'action',
        status: 'done',
        state_effect: 'inline',
        spec: { responsibility: 'AI 改图后，当前页面原地刷新，不丢位置' },
        anchors: [{ id: 'boards', path: 'web/src/useBoards.ts' }],
      },
    ],
    [
      { source: 'page-canvas', target: 'act-drill', label: '打开模块' },
      { source: 'page-canvas', target: 'act-live-update', label: '实时推送', kind: 'guard' },
      { source: 'act-drill', target: 'br-child-exists' },
      { source: 'br-child-exists', target: 'out-subboard', label: '存在', kind: 'branch' },
      { source: 'br-child-exists', target: 'err-missing-child', label: '不存在', kind: 'branch' },
    ],
    now,
    { view_mode: 'tree', dimension: 'architecture', parent_board_id: 'live', parent_node_id: 'canvas' },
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
  };
}

/**
 * Built-in example run for the read-only demo (docs/CONTRACT.md §6): an AI asked to draw the
 * project map, step by step, linked to the demo's journey and architecture nodes. Timestamps
 * end at `now` so the example always looks recent.
 */
export function createSeedRuns(now: string): HarnessRun[] {
  const end = Date.parse(now);
  const steps: Array<Omit<RunSpan, 'id' | 'seq' | 'started_at' | 'ended_at'> & { at: number }> = [
    {
      at: 0,
      stage: '外部服务',
      tool_kind: 'mcp',
      tool_name: 'get_cold_start_context',
      title: '取项目入口与报错线索',
      input_summary: '{ project_id: "demo" }',
      output_summary: '7 个入口、12 条报错原文、已有画布 0 张',
      decision_reason: '先拿到代码里的入口和报错原文，避免全仓搜索',
      status: 'ok',
      board_id: 'journey-map-flow',
      node_id: 'map-drawn',
      files: ['server/src/tools.ts'],
      duration_ms: 180,
      cost_label: null,
    },
    {
      at: 2_400,
      stage: '读代码',
      tool_kind: 'file',
      tool_name: 'Read',
      title: '读搜索接口与待办队列',
      input_summary: 'server/src/search.ts, server/src/requests.ts',
      output_summary: '找到 search()、RequestStore 两个入口',
      status: 'ok',
      board_id: 'journey',
      node_id: 'search',
      files: ['server/src/search.ts', 'server/src/requests.ts'],
      duration_ms: 950,
      cost_label: null,
    },
    {
      at: 6_100,
      stage: '意图判断',
      tool_kind: 'llm',
      tool_name: 'claude-opus',
      title: '决定先画用户全流程，再画系统架构',
      input_summary: '入口清单 + 两个核心文件',
      output_summary: '用户全流程 7 张卡片，系统架构 7 个模块',
      decision_reason: '用户第一次打开最想知道「怎么用」，所以 journey 作为默认首页',
      status: 'ok',
      board_id: 'journey',
      node_id: 'open-map',
      duration_ms: 8_400,
      cost_label: '3.2k tokens',
    },
    {
      at: 15_000,
      stage: '写入地图',
      tool_kind: 'mcp',
      tool_name: 'sync_pipeline',
      title: '写入「用户全流程」画布',
      input_summary: '{ board_id: "journey", dimension: "journey", nodes: 7 }',
      output_summary: '写入成功，1 条警告：「点 Logo」未写 return_target',
      status: 'retry',
      board_id: 'journey',
      node_id: 'logo-home',
      duration_ms: 320,
      cost_label: null,
    },
    {
      at: 16_200,
      stage: '写入地图',
      tool_kind: 'mcp',
      tool_name: 'upsert_nodes',
      title: '补上「回到首页」并写入系统架构',
      input_summary: '{ board_id: "journey", nodes: [{ id: "logo-home" }] } + { board_id: "live", nodes: 7 }',
      output_summary: '两张图都已写入',
      decision_reason: '只补缺的字段，用增量更新，不覆盖整张图',
      status: 'ok',
      board_id: 'live',
      node_id: 'mcp-tools',
      duration_ms: 260,
      cost_label: null,
    },
    {
      at: 17_500,
      stage: '自检',
      tool_kind: 'cli',
      tool_name: 'check_drift',
      title: '核对每张卡片都对得上代码',
      output_summary: '有代码位置的 21 张卡片：ok 21 · stale 0 · missing 0',
      status: 'ok',
      board_id: 'journey-map-flow',
      node_id: 'map-drawn',
      files: ['server/src/store.ts'],
      duration_ms: 640,
      cost_label: null,
    },
  ];
  const start = end - 18_200;
  const spans: RunSpan[] = steps.map(({ at, ...rest }, i) => {
    const started = new Date(start + at).toISOString();
    const ended = new Date(start + at + (rest.duration_ms ?? 0)).toISOString();
    return { id: `SP-${String(i + 1).padStart(2, '0')}`, seq: i + 1, ...rest, started_at: started, ended_at: ended };
  });
  return [
    {
      id: 'RUN-DEMO-01',
      project_id: 'demo',
      source: 'mcp',
      harness: 'Claude Code',
      title: '画出 Glasspipe 的用户全流程和系统架构',
      trigger: '用户在 AI 对话里说：用 Glasspipe 画出这个项目的整体框架和核心流程',
      status: 'ok',
      summary: '6 步完成：读入口 → 判断 → 写两张图 → 补字段重试一次 → 自检全部通过',
      total_duration_ms: 18_200,
      total_cost_label: '3.2k tokens',
      spans,
      started_at: new Date(start).toISOString(),
      ended_at: now,
      updated_at: now,
    },
  ];
}
