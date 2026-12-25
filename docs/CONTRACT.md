# agent-pipeline-board Interface Contract (V0.5 — Explorer + Graph Dual View, Code Locator, AI Command Notes & Live Tool-Call Stream)

This document is the single source of truth shared between `server/` and `web/`.
Glasspipe closes the full 4-step developer loop across any project (Web, Feishu Bot, CLI, AI pipeline) and any AI client:
1. **Understand the architecture & behavior tree** cleanly via default zero-truncation **Miller Columns Explorer** + 1-click **Topology Graph**.
2. **Locate real code by module** via safe read-only in-app file & directory inspection (`GET /api/file`).
3. **Command AI directly from the architecture** via persisted per-node `human_notes` (readable over MCP) + 1-click structured AI optimization prompt generation.
4. **Watch real-time Agent activity live** via local **Claude Code & Codex JSONL tool-call stream** (`Read`/`Edit`/`Write`/`Bash`) + Git dirty files & commits.

## 1. HTTP & WebSocket Endpoints (Port `3100`)

- `GET /health`
- `GET /api/boards` -> `{ version: 1, project_name, project_dir, boards, live_activity }`
- `GET /api/activity` -> `{ activity: LiveActivity | null }`
- **NEW `GET /api/file?path=<repo-relative-path>`** (read-only code & directory explorer, strictly confined inside `project_dir`):
  - Returns `200 OK`:
    - Directory: `{ kind: "directory", path: string, abs_path: string, entries: Array<{ name: string, path: string, kind: "file" | "directory", size?: number }> }`
    - File: `{ kind: "file", path: string, abs_path: string, language: string, line_count: number, truncated: boolean, content: string }`
  - Security: rejects path traversal (`..`), symlinks escaping `project_dir`, sensitive secret files (`.env*`, `*.pem`, `*.key`, `id_rsa`, `id_ed25519`, `.npmrc`, `credentials.json`, `.git/`, `node_modules/`), binary/NUL files (`415` or `403`), caps at 400 lines / 200 KB (`truncated: true`).
- **NEW Human Optimization Notes REST API** (serialized via store mutex, persisted to `boards.json`, immediately broadcasts WS `board_updated`):
  - `POST /api/boards/:boardId/nodes/:nodeId/notes` with `{ text: string }` -> `201 Created`: `{ note: HumanNote, board: PipelineBoard }`
  - `PATCH /api/boards/:boardId/nodes/:nodeId/notes/:noteId` with `{ resolved?: boolean, text?: string }` -> `200 OK`: `{ note: HumanNote, board: PipelineBoard }`
  - `DELETE /api/boards/:boardId/nodes/:nodeId/notes/:noteId` -> `200 OK`: `{ deleted: true, board: PipelineBoard }`
  - CORS MUST allow `GET, POST, PATCH, DELETE, OPTIONS`.
- `POST /mcp`, `GET /mcp`, `DELETE /mcp` (MCP Streamable HTTP)
- `ws://localhost:3100/ws` (`snapshot`, `board_updated`, `activity_updated`, `ping`/`pong`)

## 2. Shared Data Schema Additions (Backward-Compatible V0.5)

```ts
export interface HumanNote {
  id: string;
  text: string;
  created_at: string; // ISO 8601
  resolved?: boolean;
}

export type LiveActionKind = 'read' | 'edit' | 'write' | 'command' | 'search' | 'other';

export interface LiveAgentEvent {
  id: string;
  agent: string;           // "claude" | "codex" | ...
  action: LiveActionKind;
  tool: string;            // Raw tool name e.g. "Read", "Edit", "Bash", "exec_command"
  summary: string;         // Secret-redacted short description (<= 140 chars)
  files: string[];         // Repo-relative file paths touched/referenced by this call
  timestamp: string;       // ISO 8601
  is_live: boolean;        // True if timestamp is within last 90 seconds
}
```

### Additions to `PipelineNode`:
- `human_notes?: HumanNote[]` (persisted on node; returned by MCP `get_pipeline_context` so Agents can directly read unresolved user optimization requests!)

### Additions to `NodeLiveActivity`:
- `live_events?: LiveAgentEvent[]` (recent tool calls touching this node, newest first, up to 8)
- `is_actively_touched?: boolean` (true if `dirty_files.length > 0` OR any `live_events` has `is_live === true`)

### Additions to `LiveActivity`:
- `live_events?: LiveAgentEvent[]` (global timeline of up to 25 newest real-time tool calls from Claude Code / Codex sessions belonging to `project_dir` or its git worktrees)

## 3. Live Agent Session Log Parsing (`server/src/watcher.ts`)

- Scans recent JSONL session logs (modified within last 30 minutes, reading at most the last 96 KB tail per file, capped to newest 6 session files, strictly fail-soft & non-blocking):
  - **Claude Code**: `~/.claude/projects/<encoded-dir>/*.jsonl` where `<encoded-dir>` matches `project_dir` or any git worktree path (`absPath.replace(/[^a-zA-Z0-9_-]/g, '-')` / leading `-`). Extracts `type === "assistant"` -> `message.content[]` entries with `type === "tool_use"` (`Read`, `Edit`, `Write`, `MultiEdit`, `Bash`, `Grep`, `Glob`), mapping `file_path`/`path` or repo paths inside `command` to repo-relative paths.
  - **Codex**: `~/.codex/sessions/*/*/*/rollout-*.jsonl` (override base via `PIPELINE_CLAUDE_DIR` / `PIPELINE_CODEX_DIR` for tests!). Checks session header `session_meta.payload.cwd` matches `project_dir` or any worktree; extracts `type === "response_item"` with `payload.type === "function_call" | "custom_tool_call"` (`exec_command`, `apply_patch`, `read_file`, etc.).
- Redacts potential secrets/tokens from command summaries before emitting.
- Maps all extracted `files` onto board nodes via the exact same `module_path` / `files_changed` matcher (marking `is_actively_touched: true` whenever a live event < 90s hits a node!).

## 4. V0.5 Frontend UX Contract (`web/`)

1. **Dual View Mode Switcher in Header (`结构穿透` Default | `拓扑连线`)**:
   - **结构穿透 (`explorer`, default)**:
     - Clean horizontal **Miller Columns** driven by the hierarchy path (`Root Board` → selected drillable node's child board → deeper child board...), each column comfortably `280–310px` wide with smooth native vertical scroll, **zero zoom, zero truncation of titles**, clear `kind` badges, live pulsing Agent tool-call ticker (`● claude 正在编辑 ...`), error count pill, unresolved optimization note pill (`✎ N`), and `›` drill indicator.
     - Right side houses an always-available, spacious **Node Inspector & Action Workbench** (no squinting or cramped floating modals!):
       - Upstream / downstream edge links (clickable chips to jump directly to connected sibling/peer modules so flow relationships stay crystal clear!).
       - Full untruncated **Trigger**, **Expected Outcome**, **Responsibility / I/O**, and **All Error Cases**.
       - **In-App Code Locator (`CodePreview`)**: Clickable file/folder chips parsed from `module_path` & `files_changed` that fetch `GET /api/file` to browse directories and inspect real syntax-clean source code with line numbers right inside the inspector (+ 1-click Copy Path).
       - **「指挥 AI 改造」Command & Notes Box**: Add/resolve/delete persisted `human_notes` via REST API + **1-click 「复制精准 AI 改造指令」** button assembling a crisp prompt (project, breadcrumb path, module, code paths, trigger/outcome/errors, user's optimization note) ready to paste into any AI client!
       - **Live Agent Activity Timeline** for this node (live tool calls + dirty files + recent commits).
   - **拓扑连线 (`graph`)**:
     - Clean V0.4 React Flow visual topology diagram (with the collapsible Left Outline Tree & right `NodeDrawer` enhanced with the exact same Code Locator, `human_notes`, AI prompt copy, and live tool-call badges!).
2. **Top Activity Radar Upgrade**:
   - When any `live_events` entry has `is_live: true`, top radar pill pulses blue with the newest live action (e.g., `● claude · 正在编辑 github-import.ts · 4s 前`); clicking opens the popover featuring a **实时操作流 (Live Tool Calls)** section above running processes, dirty files, and recent commits.
