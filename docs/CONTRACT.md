# agent-pipeline-board Interface Contract (V0.3 — Recursive Drill-Down Architecture & Behavior Trees)

This document is the single source of truth shared between `server/` and `web/`.
Glasspipe models any target project as a **recursive, zoomable hierarchy**:
- Top-level boards show the clean system architecture (`view_mode: "architecture"`).
- Any node at ANY depth may set `child_board_id` to drill down into a detailed sub-board or behavior tree (`view_mode: "tree"`), all the way down to individual pages, buttons/actions, triggers, success outcomes, and exact error conditions & messages.
- Live Agent takeover (`assignee` / `in_progress` / `blocked`) on any deep leaf node automatically bubbles up across every ancestor node in the hierarchy.

## 1. Ports, URLs & External Project Targeting

- Backend HTTP + MCP + WebSocket server: `http://localhost:3100` (env `PORT`, default `3100`)
  - Health: `GET /health`
  - Snapshot REST API: `GET /api/boards`
  - MCP Streamable HTTP endpoint: `/mcp` (`POST`, `GET`, `DELETE`)
  - WebSocket endpoint: `ws://localhost:3100/ws`
- Frontend Vite dev server: `http://localhost:5173`
  - Env overrides: `VITE_API_URL` (default `http://localhost:3100`), `VITE_WS_URL` (default `ws://localhost:3100/ws`)
- External project targeting: `./start.sh [target_project_dir]`, `PIPELINE_PROJECT_DIR`, `PIPELINE_DATA_FILE` (precedence: `PIPELINE_DATA_FILE` > `PIPELINE_PROJECT_DIR` > repo root).

## 2. Shared Data Schema (Backward-Compatible V0.3 Extension)

```ts
export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export type NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error';

export type BoardViewMode = 'architecture' | 'tree';

export interface ErrorCase {
  condition: string;     // Exact condition triggering this error (e.g. "File exceeds 20 MB")
  code?: string;         // HTTP status or internal code (e.g. "413", "ZIP_SLIP")
  message: string;       // Exact user-facing error message shown in UI / CLI
  suggestion?: string;   // Exact recovery guidance shown to user/agent
}

export interface NodeSpec {
  responsibility?: string;
  inputs?: string[];
  outputs?: string[];
}

export interface NodeDetail {
  summary?: string;
  files_changed?: string[];
  blocker?: string | null;
}

export interface PipelineNode {
  id: string;
  title: string;
  kind?: NodeKind;               // Default "module"
  layer?: string | null;         // Architectural layer (used in "architecture" view_mode)
  module_path?: string | null;   // Source path (e.g. "apps/web/src/components/UploadModal.tsx")
  child_board_id?: string | null;// Drill-down link to a deeper sub-board (supports infinite depth!)
  trigger?: string | null;       // Exact user action / event / API triggering this node
  outcome?: string | null;       // Exact success output / UI state / side effect produced
  error_cases?: ErrorCase[];     // Detailed error conditions, codes, exact UI messages & suggestions
  assignee?: string | null;      // Active agent working on this node
  current_task?: string | null;  // Brief live description of agent's current action
  status: NodeStatus;
  position: { x: number; y: number };
  spec: NodeSpec;
  detail: NodeDetail;
  updated_at: string; // ISO 8601
}

export interface PipelineEdge {
  id: string;
  source: string;
  target: string;
  label?: string; // Protocol, trigger action, or branch condition label
}

export interface PipelineBoard {
  board_id: string;
  title: string;
  description?: string;
  view_mode?: BoardViewMode;     // Default "architecture"
  parent_board_id?: string | null;
  parent_node_id?: string | null;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updated_at: string; // ISO 8601
}

export interface BoardsStore {
  version: 1;
  project_name?: string;
  boards: Record<string, PipelineBoard>;
}
```

## 3. Auto-Layout Rules (`server/src/layout.ts`)

- When `view_mode === 'tree'` and nodes omit `position`:
  - Compute a clean **left-to-right hierarchical tree layout** from root(s) (in-degree 0) following directed edges:
    - Depth along X axis (`xStep = 350`), non-overlapping vertical subtree bands along Y axis (`yLeafStep = 175`), parent vertically centered across its direct children!
    - Disconnected or cyclic leftovers are placed cleanly below without overlapping any placed node.
    - Explicit manual `position` coordinates are always preserved.
- When `view_mode === 'architecture'` (or omitted):
  - Keep V0.2 `layer`-column layout (`xStep = 340`, `yStep = 190`), falling back to topological depth when no `layer` is provided.

## 4. MCP Tools (All default `board_id = "live"`)

1. `sync_pipeline`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `title?: string`
     - `description?: string`
     - `view_mode?: BoardViewMode` (`"architecture"` | `"tree"`)
     - `parent_board_id?: string | null`
     - `parent_node_id?: string | null`
     - `nodes`: array supporting all `PipelineNode` optional fields (`kind`, `layer`, `module_path`, `child_board_id`, `trigger`, `outcome`, `error_cases`, `assignee`, `current_task`, `status`, `position`, `spec`, `detail`).
     - `edges`: array of `{ id?, source, target, label? }`
   - Behavior: Creates or replaces the board, applies `tree` or `architecture` auto-layout for nodes missing `position`, persists atomically, and broadcasts `board_updated`.

2. `assign_task`
   - Inputs: `board_id?`, `node_id`, `assignee`, `current_task?`, `spec?`

3. `update_node`
   - Inputs: `board_id?`, `node_id`, `status?`, `assignee?`, `current_task?`, `layer?`, `module_path?`, `kind?`, `child_board_id?`, `trigger?`, `outcome?`, `error_cases?`
   - Passing `""` or `null` clears nullable string fields (`current_task`, `layer`, `module_path`, `child_board_id`, `trigger`, `outcome`); passing `assignee: null` releases agent takeover.

4. `log_detail`
   - Inputs: `board_id?`, `node_id`, `summary?`, `files_changed?`, `blocker?`

5. `get_pipeline_context`
   - Inputs: `board_id?`, `node_id?`
   - Returns full board (or node + incoming/outgoing edges + if `child_board_id` exists in store, lightweight `child_board_summary: { board_id, title, view_mode, node_count, active_agents }` for easy recursive navigation).

## 5. Recursive Agent Rollup & Breadcrumb UX Contract (`web/`)

- **Root Tabs vs Sub-boards**:
  - Top Tabs display **root boards** (boards that are NOT referenced as a `child_board_id` by another board and have no valid `parent_board_id` in the store; `"live"` is always pinned first).
  - Sub-boards are entered by clicking a node's **drill-down button (`展开内部 ↗`)** or double-clicking a node with `child_board_id`.
- **Breadcrumb Bar**:
  - Whenever viewing a sub-board (or any board with ancestors), display a crisp breadcrumb trail (e.g. `TripoSkills 系统架构 › 前端展示层 › 上传 Skill 弹窗 › GitHub 仓库直导`) plus a **`← 返回上一层`** button so the user can step up to any ancestor in one click.
- **Recursive Ancestor Rollup (Bubbling)**:
  - For any node with `child_board_id`, recursively traverse all descendant boards (cycle-safe) to compute:
    - total descendant node count & direct child board count
    - active agents (`in_progress` / `blocked` / assigned) anywhere inside the subtree
    - blocked count anywhere inside the subtree
  - Display this live summary on EVERY ancestor card (all layers, all depths — not only frontend!) so active agent work or blockers deep in a leaf branch are visible from the top level all the way down.
- **Behavior Tree Card & Drawer UX**:
  - Distinct visual badges & accents per `kind` (`module`, `page`, `action`, `branch`, `outcome`, `error`).
  - Show compact `trigger` / `outcome` / `error_cases` count preview directly on tree cards, and render the complete untruncated **Trigger**, **Expected Outcome**, and **Detailed Error Cases (condition + code + exact message + suggestion)** inside the right-hand `NodeDrawer`!
