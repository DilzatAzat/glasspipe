# agent-pipeline-board Interface Contract (V0.4 — Readable Hierarchy, Outline Tree & Universal Live Activity Watcher)

This document is the single source of truth shared between `server/` and `web/`.
Glasspipe is a **domain-agnostic, zero-lock-in** project architecture & behavior-tree radar that works for Web apps, pure chat/Feishu bots, CLI tools, AI pipelines, or any multi-module repo — across Ghostty/tmux, Cursor, VS Code, Claude Code, Codex, and Antigravity.

## 1. Ports, URLs & External Project Targeting

- Backend HTTP + MCP + WebSocket server: `http://localhost:3100` (env `PORT`, default `3100`)
  - Health: `GET /health`
  - Snapshot REST API: `GET /api/boards` (includes `live_activity` when watcher is active)
  - Live Activity REST API: `GET /api/activity` -> `{ activity: LiveActivity | null }`
  - MCP Streamable HTTP endpoint: `/mcp` (`POST`, `GET`, `DELETE`)
  - WebSocket endpoint: `ws://localhost:3100/ws`
- Frontend Vite dev server: `http://localhost:5173`
- External project targeting: `./start.sh [target_project_dir]`, `PIPELINE_PROJECT_DIR`, `PIPELINE_DATA_FILE` (precedence: `PIPELINE_DATA_FILE` > `PIPELINE_PROJECT_DIR` > repo root).
- Watcher toggle: enabled automatically when `project_dir` exists; disable with `PIPELINE_WATCH=0`, override poll interval with `PIPELINE_WATCH_INTERVAL_MS` (default `3000`).

## 2. Shared Data Schema (Backward-Compatible V0.4 Extension)

All V0.1 / V0.2 / V0.3 `PipelineNode`, `PipelineEdge`, `PipelineBoard`, `BoardsStore` types remain 100% compatible:
- `NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done'`
- `NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error'`
- `BoardViewMode = 'architecture' | 'tree'`
- `ErrorCase = { condition: string; code?: string; message: string; suggestion?: string }`
- `layer` is completely free-form (any number of layers, or omitted for non-layered / pure graph / bot architectures).
- `child_board_id` supports arbitrary recursive drill-down depth.

### New V0.4 Live Passive Activity Overlay (Runtime-only, NOT persisted into `boards.json`)

```ts
export interface DetectedAgentProcess {
  pid: number;
  agent: string;         // Normalized name: "claude" | "codex" | "antigravity" | "cursor" | "aider" | string
  cwd: string;           // Absolute working directory matched to project_dir or one of its worktrees
  worktree?: string | null; // Basename or relative label if running inside a secondary git worktree
  branch?: string | null;
}

export interface RecentCommit {
  hash: string;          // Short SHA (7 chars)
  timestamp: string;     // ISO 8601
  subject: string;
  files: string[];       // Repo-relative paths touched in this commit
}

export interface NodeLiveActivity {
  dirty_files: string[];       // Currently modified/untracked files matching this node
  recent_files: string[];      // Files touched in recent commits (within recent window) matching this node
  recent_commits: Array<{ hash: string; subject: string; timestamp: string }>;
  agents: string[];            // Active agent names inferred from worktrees/processes touching this node
  last_active_at: string | null;
}

export interface LiveActivity {
  project_dir: string;
  project_name: string;
  scanned_at: string;          // ISO 8601
  active_agents: DetectedAgentProcess[];
  worktrees: Array<{ path: string; branch: string | null; dirty_count: number; is_main: boolean }>;
  dirty_files: string[];       // Repo-relative paths currently dirty across main repo + worktrees
  recent_commits: RecentCommit[];
  recent_reports: Array<{ name: string; title?: string; updated_at: string }>;
  /** Keyed by `${board_id}:${node_id}` for every node matched by dirty or recent files */
  node_matches: Record<string, NodeLiveActivity>;
}
```

## 3. Comfortable Auto-Layout Rules (`server/src/layout.ts`)

Cards are widened to `296px` for comfortable, untruncated reading:
- `view_mode === 'tree'` (nodes without explicit `position`):
  - Left-to-right hierarchical tree: **`xStep = 400`**, **`yLeafStep = 210`**, parent vertically centered across direct children, zero overlap with manual coordinates.
- `view_mode === 'architecture'` (or omitted):
  - Free-form `layer` column layout: **`xStep = 390`**, **`yStep = 215`**; if no nodes specify `layer`, topological depth layout with zero forced swimlanes.

## 4. WebSocket Protocol Additions (`ws://localhost:3100/ws`)

1. `snapshot` (on connect): includes optional `live_activity?: LiveActivity | null` alongside `project_name` and `boards`.
2. `board_updated` (on MCP write): includes optional `live_activity?: LiveActivity | null` (re-matched against updated nodes!).
3. `activity_updated` (pushed by watcher whenever `LiveActivity` meaningfully changes):
```json
{
  "type": "activity_updated",
  "project_name": "skill-platform",
  "activity": { "...": "..." },
  "timestamp": "2026-12-25T07:40:00.000Z"
}
```

## 5. V0.4 Frontend Readability & UX Contract (`web/`)

1. **Collapsible Left Global Outline Tree (`OutlineSidebar`)**:
   - Displays the entire project hierarchy (root boards + recursive drillable child boards & key nodes) with node counts and live pulsing status dots (both MCP active agents AND passive detected dirty/recent activity).
   - Clicking any board or node navigates immediately to that board and selects the node.
   - Collapsible via a clean toolbar toggle button so users can maximize canvas width anytime.
2. **Comfortable, Low-Noise Cards (`296px` wide)**:
   - Generous padding, crisp 2-line title (not clipped awkwardly), calm elevated card surfaces.
   - In `view_mode: 'tree'`, **omit raw `module_path`** from the card face (keep full path in right drawer!) and show a clean 2-line readable summary of `trigger` / `outcome` / top error message.
   - Show subtle live passive badges on matched nodes:
     - **实时改动中** (blue pulsing pill when `dirty_files.length > 0`)
     - **近期变更** (soft emerald/sky pill when `recent_files.length > 0` without dirty files)
     - Both bubble up across every ancestor node and left outline branch!
3. **Readable Zoom Floor & Snug Layer Bands**:
   - `fitView` MUST enforce a readable minimum zoom floor (**`minZoom >= 0.78`**, e.g. `0.8`–`1.05`) so switching into a dense tree never shrinks text down to unreadable 54% ant-size; users can smoothly pan/zoom when trees are tall.
   - In `architecture` mode, each `layer` band hugs **its own column's bounding box height** (never stretching a 1-node column into a giant empty box); boards without `layer` render cleanly with zero dashed boxes.
4. **Top Bar Live Activity Radar**:
   - Shows a clickable **Live Activity Pill** summarizing detected running local Agent processes (`claude` / `codex` / `antigravity`), active worktrees, dirty files, and recent commits — clicking opens a clean popover/panel with full details so the user immediately sees real-time agent traces even before MCP is connected.
