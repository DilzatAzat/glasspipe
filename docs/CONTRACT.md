# agent-pipeline-board Interface Contract (V0.2 — Project Architecture + Live Agent Overlay)

This document is the single source of truth shared between `server/` and `web/`.
Glasspipe is a companion architecture radar that serves **other projects**: each canvas represents a project's **system modules & data-flow architecture**, with **live AI agent takeover activity** overlaid onto whichever module an agent is actively working on.

## 1. Ports, URLs & External Project Targeting

- Backend HTTP + MCP + WebSocket server: `http://localhost:3100` (env `PORT`, default `3100`)
  - Health: `GET /health`
  - Snapshot REST API: `GET /api/boards`
  - MCP Streamable HTTP endpoint: `/mcp` (`POST`, `GET`, `DELETE`)
  - WebSocket endpoint: `ws://localhost:3100/ws`
- Frontend Vite dev server: `http://localhost:5173`
  - Env overrides (optional): `VITE_API_URL` (default `http://localhost:3100`), `VITE_WS_URL` (default `ws://localhost:3100/ws`)
- Serving another project:
  - `./start.sh [target_project_dir]` (or `PIPELINE_PROJECT_DIR=/path/to/project` / `PIPELINE_DATA_FILE=/path/to/boards.json`)
  - When `target_project_dir` or `PIPELINE_PROJECT_DIR` is provided, data persists to `<target_project_dir>/.pipeline/boards.json` and `/health` + `/api/boards` expose `project_name` / `project_dir` metadata so the UI shows which project is currently being observed.
- Backend MUST enable CORS (`Access-Control-Allow-Origin: *`, methods `GET, POST, DELETE, OPTIONS`, headers `Content-Type, mcp-session-id, mcp-protocol-version, Last-Event-ID, Accept`, expose `mcp-session-id`).

## 2. Persistence

- File path: `<project_dir>/.pipeline/boards.json` (env `PIPELINE_DATA_FILE` takes highest precedence, then `PIPELINE_PROJECT_DIR`, else repo root).
- Concurrency: in-memory async mutex/queue serializing all read-modify-write operations, with atomic writes (write `.tmp` then `rename`).
- Initial state (if `boards.json` does not exist): auto-seed **two architecture-first boards**:
  1. `"live"` (`"Live Architecture"`): a realistic 6-module layered system architecture (e.g., `Client / UI` → `Gateway / Protocol` → `Core Engine` → `Storage & Events`) where 1–2 specific modules are actively taken over by agents (`claude` / `codex` with `current_task`, `in_progress` / `blocked`) while other modules sit calmly as `done` or `todo`.
  2. `"ref-rag-agent"` (`"Ref: RAG Agent System"`): a realistic 6-module open-source reference architecture (e.g., `Query Ingress`, `Intent Router`, `Hybrid Retriever`, `Vector & Graph Store`, `Tool Sandbox`, `Response Synthesizer`) demonstrating how Glasspipe compares reference architectures alongside the live project.

## 3. Shared Data Schema (Backward-Compatible V0.2 Extension)

```ts
export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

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
  title: string;                 // Architecture module name (e.g. "MCP Protocol Router")
  layer?: string | null;         // Architectural layer/group (e.g. "Client", "Gateway", "Core", "Storage")
  module_path?: string | null;   // Source path owned by module (e.g. "server/src/mcpHttp.ts")
  assignee?: string | null;      // Active/owning agent currently working on this module (e.g. "claude", "codex")
  current_task?: string | null;  // Brief live description of what the agent is currently doing in this module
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
  label?: string; // Data/protocol flow label (e.g. "JSON-RPC / HTTP", "WS push", "SQL query")
}

export interface PipelineBoard {
  board_id: string;
  title: string;
  description?: string; // Optional short summary of the system/architecture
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

## 4. MCP Tools (All default `board_id = "live"`)

1. `sync_pipeline`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `title?: string`
     - `description?: string`
     - `nodes`: array of `{ id, title, layer?, module_path?, assignee?, current_task?, status?, position?, spec?, detail? }`
     - `edges`: array of `{ id?, source, target, label? }`
   - Behavior: Creates or replaces the board's module architecture and data-flow edges. When `position` is omitted, auto-layouts left-to-right **grouped by `layer` column** (preserving first-seen layer order when `layer` is used, falling back to topological depth otherwise; generous spacing e.g. x=340, y=180 so architecture cards never collide). Persists and broadcasts `board_updated`.

2. `assign_task`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id: string`
     - `assignee: string`
     - `current_task?: string` (optional live task description of what this agent is doing inside the module)
     - `spec?: { responsibility?: string, inputs?: string[], outputs?: string[] }` (optional so an agent can take over an existing documented module without rewriting its spec)
   - Behavior: Assigns an agent to take over the architecture module, sets `assignee`, optionally sets `current_task`, merges `spec` if provided. Persists and broadcasts `board_updated`.

3. `update_node`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id: string`
     - `status?: NodeStatus`
     - `assignee?: string | null` (`null` releases the agent from the module!)
     - `current_task?: string | null` (`null` or `""` clears current_task)
     - `layer?: string | null`
     - `module_path?: string | null`
   - Behavior: Updates live takeover / status / architecture metadata on the target module. Persists and broadcasts `board_updated`.

4. `log_detail`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id: string`
     - `summary?: string`
     - `files_changed?: string[]`
     - `blocker?: string | null` (empty string `""` or `null` clears the blocker)
   - Behavior: Merges provided fields into `node.detail`. Persists and broadcasts `board_updated`.

5. `get_pipeline_context`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id?: string`
   - Behavior:
     - If `node_id` is omitted: returns `{ board_id, available_boards: string[], board: PipelineBoard }`.
     - If `node_id` is provided: returns `{ board_id, node: PipelineNode, incoming_edges: PipelineEdge[], outgoing_edges: PipelineEdge[] }`.

## 5. HTTP & WebSocket Protocol

### HTTP
- `GET /health` -> `200 OK`: `{ "ok": true, "project_name": "...", "boards": ["live", ...] }`
- `GET /api/boards` -> `200 OK`: `{ "version": 1, "project_name": "...", "boards": { ... } }`

### WebSocket (`ws://localhost:3100/ws`)
Server -> Client messages:
1. Initial hydration on connect:
```json
{
  "type": "snapshot",
  "project_name": "glasspipe",
  "boards": { "live": { "...": "..." } },
  "timestamp": "2026-12-25T03:30:00.000Z"
}
```
2. Real-time mutation broadcast:
```json
{
  "type": "board_updated",
  "project_name": "glasspipe",
  "board_id": "live",
  "board": { "...": "..." },
  "boards": { "live": { "...": "..." } },
  "event": "update_node",
  "timestamp": "2026-12-25T03:30:01.000Z"
}
```
3. Heartbeat: `{ "type": "ping" }` -> `{ "type": "pong", "timestamp": "..." }`.
