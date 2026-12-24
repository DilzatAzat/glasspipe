# agent-pipeline-board Interface Contract (MVP)

This document is the single source of truth shared between `server/` and `web/`.

## 1. Ports & URLs

- Backend HTTP + MCP + WebSocket server: `http://localhost:3100` (env `PORT`, default `3100`)
  - Health: `GET /health`
  - Snapshot REST API: `GET /api/boards`
  - MCP Streamable HTTP endpoint: `/mcp` (`POST`, `GET`, `DELETE`)
  - WebSocket endpoint: `ws://localhost:3100/ws`
- Frontend Vite dev server: `http://localhost:5173`
  - Env overrides (optional): `VITE_API_URL` (default `http://localhost:3100`), `VITE_WS_URL` (default `ws://localhost:3100/ws`)
- Backend MUST enable CORS (`Access-Control-Allow-Origin: *`, methods `GET, POST, DELETE, OPTIONS`, headers `Content-Type, mcp-session-id, Accept`) for local browser & MCP access.

## 2. Persistence

- File path: `<repo_root>/.pipeline/boards.json` (env `PIPELINE_DATA_FILE` overrides this).
- Concurrency: in-memory async mutex/queue serializing all read-modify-write operations, with atomic writes (write `.tmp` then `rename`).
- Initial state (if `.pipeline/boards.json` does not exist): auto-seed a default `"live"` board with a 4-node starter pipeline so the UI immediately displays an illustrative workflow (`done`, `in_progress`, `todo`, `blocked` or clean starter nodes) until overwritten by `sync_pipeline`.

## 3. Shared Data Schema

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
  title: string;
  assignee?: string | null;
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
  label?: string;
}

export interface PipelineBoard {
  board_id: string;
  title: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updated_at: string; // ISO 8601
}

export interface BoardsStore {
  version: 1;
  boards: Record<string, PipelineBoard>;
}
```

## 4. MCP Tools (All default `board_id = "live"`)

1. `sync_pipeline`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `title?: string` (optional display title; defaults to `board_id === "live" ? "Live Pipeline" : board_id`)
     - `nodes`: array of `{ id: string, title: string, assignee?: string | null, status?: NodeStatus, position?: { x: number, y: number }, spec?: NodeSpec, detail?: NodeDetail }`
     - `edges`: array of `{ id?: string, source: string, target: string, label?: string }`
   - Behavior: Creates or replaces the board's `nodes` and `edges`. Defaults `status` to `"todo"`, `spec` to `{}`, `detail` to `{}`. Auto-assigns layered left-to-right `position` coordinates when `position` is omitted. Persists and broadcasts `board_updated`.

2. `assign_task`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id: string`
     - `assignee: string`
     - `spec: { responsibility?: string, inputs?: string[], outputs?: string[] }`
   - Behavior: Updates `assignee` and merges `spec` on the target node. Errors clearly if board or node does not exist. Persists and broadcasts `board_updated`.

3. `update_node`
   - Inputs:
     - `board_id?: string` (default `"live"`)
     - `node_id: string`
     - `status?: NodeStatus`
     - `assignee?: string | null`
   - Behavior: Updates `status` and/or `assignee` on the target node. Persists and broadcasts `board_updated`.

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
- `GET /health` -> `200 OK`: `{ "ok": true, "boards": ["live", ...] }`
- `GET /api/boards` -> `200 OK`: `{ "version": 1, "boards": { ... } }`

### WebSocket (`ws://localhost:3100/ws`)
Server -> Client messages:
1. Initial hydration on connect:
```json
{
  "type": "snapshot",
  "boards": { "live": { "...": "..." } },
  "timestamp": "2026-12-24T11:00:00.000Z"
}
```
2. Real-time mutation broadcast (fired immediately after any mutating MCP tool completes):
```json
{
  "type": "board_updated",
  "board_id": "live",
  "board": { "...": "..." },
  "boards": { "live": { "...": "..." } },
  "event": "update_node",
  "timestamp": "2026-12-24T11:00:01.000Z"
}
```
3. Heartbeat response:
Client may send `{ "type": "ping" }`, server replies `{ "type": "pong", "timestamp": "..." }`.
