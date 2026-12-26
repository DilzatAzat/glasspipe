# Glasspipe Interface Contract (V0.6 — Project Isolation, Verifiable CodeAnchors, Edge-Driven Flow, Global Search & Zero-LLM Cold Start)

This document is the single source of truth shared between `server/` and `web/`.
Glasspipe is a **code-anchored behavioral map of a repository + shared context & handoff layer for humans and AI coding agents**.
It is **NOT** an execution engine (ComfyUI), **NOT** a task-completion board (Jira), and **NOT** an unanchored static diagram (Mermaid).

---

## 1. Multi-Project Registry & Isolation (`server/src/projects.ts`)

Every real repository gets its own isolated boards store, `ProjectFiles` root, `ActivityWatcher`, anchor freshness cache, and cold-start discovery index.

### Storage Isolation Rules (Non-Destructive by Default)
- State root directory: `process.env.PIPELINE_STATE_DIR || path.join(os.homedir(), '.glasspipe')`.
- Registry file: `<state_root>/projects.json` (remembering registered project directories and `active_project_id`).
- For a real project directory `<project_dir>` (resolved via `fs.realpathSync`):
  1. If `PIPELINE_DATA_FILE` is explicitly set AND `<project_dir>` is the initial startup target, use `PIPELINE_DATA_FILE`.
  2. Else if `<project_dir>/.pipeline/boards.json` **already exists on disk**, use `<project_dir>/.pipeline/boards.json`.
  3. Else store boards in `<state_root>/projects/<project_id>/boards.json` — **NEVER create untracked `.pipeline/` inside an external repository automatically, and NEVER write `createSeedBoards()` into a real project!**
- **New real project with no boards on disk**: starts with `boards: {}` (`0` boards) and immediately triggers **Layer-0 Cold-Start Discovery (`ColdStartDiscovery`)**.
- **Built-in Read-Only Demo Project (`project_id: "demo"`)**:
  - Always available in the project list (`project_name: "Glasspipe 示例 (只读)"`, `project_dir: null`, `is_demo: true`), backed in-memory by `createSeedBoards()`.
  - Any write attempt (`POST/PATCH/DELETE` notes, `verify`, or MCP write tools while `demo` is active) MUST return `403` (`Demo project is read-only`). `GET /api/file` returns `404` (`Demo project has no local repository`).
- **Startup Registration**:
  - Registers `PIPELINE_PROJECT_DIR` (if set, else `REPO_ROOT`) and makes it active.
  - If `PIPELINE_EXTRA_PROJECTS` is set (path-list separated by `:` or `,`, ignoring non-existent paths), registers those directories too so multi-project switching works immediately out of the box.

### Multi-Project HTTP Endpoints
- `GET /api/projects` -> `200 OK`:
  ```ts
  export interface ProjectSummary {
    project_id: string;        // stable slug e.g. "skill-platform" (append short hash suffix on basename collision)
    project_name: string;      // display name (directory basename, or "Glasspipe 示例 (只读)")
    project_dir: string | null;// realpath on disk; null for "demo"
    data_file: string | null;
    is_demo: boolean;
    is_active: boolean;
    board_count: number;
    node_count: number;
    stale_count: number;
    missing_count: number;
  }
  // Response: { active_project_id: string, projects: ProjectSummary[] }
  ```
- `POST /api/projects/active` with `{ project_id?: string, project_dir?: string }` -> `200 OK`:
  - Either activates an already-registered `project_id` OR validates that `project_dir` is an existing local directory, registers it (if not yet registered), switches the active project context (swapping active store, `ProjectFiles`, `ActivityWatcher`, search & anchor index), broadcasts a fresh WS `snapshot` message to all connected clients, and returns the full `SnapshotPayload` (same shape as `GET /api/boards`).
  - Invalid/non-existent `project_dir` or unknown `project_id` returns `400` or `404` `{ error: string }`.
- `POST /api/projects/rescan` -> `200 OK`:
  - Re-runs Layer-0 Cold-Start Discovery and Anchor Freshness scan on the active project, broadcasts WS `snapshot`, and returns `{ cold_start, freshness_summary }`.

---

## 2. Shared Data Schema (`server/src/types.ts` & `web/src/pipeline.ts`)

### 2.1 Structured `CodeAnchor` & Typed `PipelineEdge`
```ts
export interface CodeAnchor {
  id?: string;
  /** Single repo-relative file or directory path (NEVER "a + b" concatenated). */
  path: string;
  /** Optional function, class, constant, component, or route symbol, e.g. "importFromGitHub" or "notFoundMessage". */
  symbol?: string;
  /** Optional exact literal string in source (e.g. error message or event key) verified via literal search. */
  text?: string;
  /** Optional human note kept separate from path resolution. */
  note?: string;
}

export type EdgeKind = 'flow' | 'branch' | 'merge' | 'call' | 'contains' | 'deploy';

export interface PipelineEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** Semantic relationship kind. When omitted: tree boards infer 'branch' (out-degree > 1) / 'merge' (in-degree > 1) / 'flow'; architecture boards infer 'call'. */
  kind?: EdgeKind;
}
```

### 2.2 `ErrorCase`, `PipelineNode` & `PipelineBoard` Additions
- `ErrorCase` adds optional `anchor_id?: string` (linking a specific error branch/message to one of `node.anchors`).
- `PipelineNode` adds:
  - `anchors?: CodeAnchor[]`: authoritative code anchors for this node.
    - **Backward-compatibility normalization**: whenever `anchors` is missing/empty but `module_path` is present, normalize `module_path` by splitting on `+` or `,`, trimming trailing `(...)` notes and `#L...` / `:line` suffixes into clean `{ path }` entries. Keep `module_path` populated (e.g. joined `anchors.map(a => a.path).join(' + ')`) for display compatibility.
  - `verified_at_commit?: string | null`: git `HEAD` commit hash when this node's anchors were last verified or updated.
  - Legacy fields (`status`, `assignee`, `current_task`, `spec`, `detail`, `position`, `human_notes`) remain optional/defaulted (`status: 'done'` on storage read/write) for backward compatibility, **but `status` / `assignee` / `current_task` are retired from the UI**.
- `PipelineBoard` adds:
  - `synced_at_commit?: string | null`: git `HEAD` commit hash when the board was synced.

---

## 3. Anchor Resolution, Line-Window Source API & Zero-LLM Drift Detection

### 3.1 Runtime Freshness Overlay (`NodeFreshness`)
Computed locally (zero LLM!) per active project across all boards, returned inside `GET /api/boards` and WS `snapshot` / `activity_updated`:

```ts
export type FreshnessState = 'ok' | 'stale' | 'missing' | 'unverified';

export interface ResolvedAnchor {
  anchor_id?: string;
  path: string;
  symbol?: string;
  text?: string;
  note?: string;
  kind: 'file' | 'directory' | 'missing';
  exists: boolean;
  /** Primary target line (1-based) to jump to when opening CodePreview. */
  focus_line?: number;
  /** All matching 1-based line numbers in `path` for `text` or `symbol` (e.g. [8, 174, 229, 242, 254, 257]). */
  match_lines?: number[];
  /** Other `"board_id:node_id"` keys in this project referencing the same file + symbol/text (or same file). */
  shared_nodes?: Array<{ board_id: string; node_id: string; title: string }>;
  /** Why resolution failed when `state === 'missing'`, e.g. "文件不存在" | "未找到目标文本或符号". */
  issue?: string;
}

export interface NodeFreshness {
  state: FreshnessState;
  /** Human-readable explanation when stale/missing, e.g. "工作区未提交改动" | "基线后有 2 次提交" | "源码路径不存在". */
  reason?: string;
  baseline_commit?: string | null;
  resolved_anchors: ResolvedAnchor[];
}
```
- **Freshness Rules**:
  1. `missing`: node has at least one anchor whose `path` does not exist on disk (or escapes `project_dir`), OR an anchor specifies `text` / `symbol` on an existing text file and **0 lines match** (literal substring match for `text`; word-boundary / identifier match for `symbol`).
  2. `stale`: all anchors resolve on disk, AND either:
     - any anchor file is currently in git `dirty_files` (staged, unstaged, or untracked), OR
     - `baseline = node.verified_at_commit || board.synced_at_commit` exists and `git log <baseline>..HEAD -- <anchor_paths>` has >= 1 commit ( batched efficiently at repo level via `git diff --name-only <baseline>..HEAD` per distinct baseline commit so 74 nodes never spawn 74 git processes!).
  3. `ok`: at least one file anchor exists & resolves, not dirty, and either matches current `HEAD` baseline or has clean verified file/text/symbol match.
  4. `unverified`: node has 0 anchors, only directory anchors with no baseline commit, or project is `is_demo` / non-git without file match.
- **Manual Verification Endpoint**:
  - `POST /api/boards/:boardId/nodes/:nodeId/verify` -> `200 OK`:
    - Re-checks the node's anchors; stamps `node.verified_at_commit = currentHeadCommit` (persisted to `boards.json`), recomputes freshness, broadcasts WS `board_updated`, and returns `{ node, board, freshness: NodeFreshness }`.

### 3.2 Upgraded `GET /api/file` (Line-Jump & Shared-Occurrence Support)
`GET /api/file?path=<repo-relative-path>[&around_line=<1-based-int>][&context=<int>][&text=<literal>][&symbol=<ident>]`
- Keeps all existing security protections (realpath confinement inside active `project_dir`, blocks `..`, symlinks escaping root, `.env*`, `*.pem`, `*.key`, credentials, binaries).
- **Directory response** (`kind: "directory"`): unchanged `{ kind: "directory", path, abs_path, entries }`.
- **File response** (`kind: "file"`):
  ```ts
  export interface FileReadResponse {
    kind: 'file';
    path: string;
    abs_path: string;
    language: string;
    line_count: number;       // total lines in full file
    start_line: number;       // 1-based first line included in `content` (default 1)
    end_line: number;         // 1-based last line included in `content`
    focus_line?: number;      // 1-based target line to highlight & auto-scroll into view
    truncated: boolean;       // true if start_line > 1 or end_line < line_count
    content: string;          // slice of lines [start_line..end_line] joined by '\n'
    matches?: Array<{ line: number; preview: string; match_kind: 'text' | 'symbol' }>;
  }
  ```
- **Windowing & Matching Behavior**:
  - Reads up to 1 MB text file safely in memory to compute total `line_count` and scan `matches` for `text` (exact substring, fallback trimmed) and/or `symbol` (identifier match).
  - Determines `focus_line`: explicit `around_line` if valid, else `matches[0]?.line`, else `undefined`.
  - Window size: if `focus_line` is set, returns `[max(1, focus_line - ctx) .. min(line_count, focus_line + ctx)]` where `ctx = clamp(context ?? 80, 20, 200)` (so even a 2,000-line file like `src/feishu-bot.ts` jumps straight to line 640 with 160 lines of crisp context!). Otherwise returns lines `1..min(line_count, 400)`.

---

## 4. Layer-0 Zero-LLM Cold-Start Scanner & Global Search

### 4.1 Cold-Start Discovery (`ColdStartDiscovery` in `server/src/scanner.ts`)
Runs deterministically (< 2s, zero LLM, max 400 source files `.ts/.tsx/.js/.jsx/.mjs/.py/.go/.rs`, skipping `node_modules`, `.git`, `dist`, `build`, `.next`, `coverage`, test fixtures > 256 KB, and secret files):

```ts
export type DiscoveredEntryKind = 'http' | 'event' | 'cli' | 'page' | 'script';

export interface DiscoveredEntry {
  id: string;
  kind: DiscoveredEntryKind;
  /** Human-readable entry label, e.g. "POST /api/v1/skills/import-github" or "飞书事件 im.message.receive_v1" or "UploadModal". */
  label: string;
  package_name?: string;
  anchor: { path: string; line: number; symbol?: string; text?: string };
}

export interface DiscoveredLiteral {
  id: string;
  message: string;
  code?: string;
  occurrences: Array<{ path: string; line: number }>;
}

export interface ColdStartDiscovery {
  scanned_at: string;
  file_count: number;
  packages: Array<{ name: string; path: string }>;
  entries: DiscoveredEntry[];          // capped at 50 highest-signal entries
  error_literals: DiscoveredLiteral[]; // capped at 60 highest-signal error/alert literals
}
```
- Returned on `GET /api/boards` (and WS `snapshot`) as `cold_start: ColdStartDiscovery | null` (always populated for real projects when `boards` is empty, and also cached for global search!).

### 4.2 Global Search (`GET /api/search?q=<query>`)
`GET /api/search?q=<query>&limit=<default 30>` -> `200 OK`:
```ts
export interface SearchHit {
  kind: 'node' | 'error_case' | 'discovered_entry' | 'discovered_literal';
  board_id?: string;
  board_title?: string;
  breadcrumb?: string[];       // e.g. ["TripoSkills 系统架构", "前端展示层", "上传 Skill", "GitHub 直导"]
  node_id?: string;
  node_title?: string;
  node_kind?: NodeKind;
  matched_field: string;       // "error_case" | "title" | "trigger" | "outcome" | "anchor" | "cold_start"
  snippet: string;             // matched text / condition / message
  anchor?: { path: string; line?: number; text?: string; symbol?: string };
}
// Response: { query: string, hits: SearchHit[] }
```
- Case-insensitive substring matching across active project's mapped boards (`error_cases[].message` & `code` ranked highest, then `title`, `anchors`, `trigger`, `outcome`) PLUS `cold_start` entries & error literals (so even unmapped branches or brand-new repos find `path:line` immediately!).

---

## 5. High-Signal Activity Grading & Incremental MCP Tools

### 5.1 Strict Evidence-Only Activity Grading (`server/src/watcher.ts`)
1. **Anchor-only file matching**: Node matching MUST match against `node.anchors[].path` (or normalized `module_path`), **NEVER** historical `detail.files_changed`.
2. **No whole-project agent name fallback**: `NodeLiveActivity.agents` MUST ONLY contain agents with direct evidence on that node's anchor paths (either an active session `edit`/`write` event touching that path within 15 minutes, or a secondary git worktree with dirty files matching that path where an agent's CWD lives in that specific worktree). **Delete the fallback that assigns all repo running processes (`antigravity, claude, codex`) to dirty nodes!**
3. **Strict `is_actively_touched` definition**:
   - `true` **ONLY** when `dirty_files.length > 0` OR there is a `live_events` entry on this node with `is_live === true` AND `(action === 'edit' || action === 'write')`.
   - Pure `read` / `search` / `command` events NEVER set `is_actively_touched = true` on module cards!

### 5.2 Snapshot Payload (`GET /api/boards` & WS `snapshot`)
```ts
export interface SnapshotPayload {
  version: 1;
  project_id: string;
  project_name: string;
  project_dir: string | null;
  is_demo: boolean;
  head_commit: string | null;
  projects: ProjectSummary[];
  boards: Record<string, PipelineBoard>;
  node_freshness: Record<string, NodeFreshness>; // keyed by `${board_id}:${node_id}`
  cold_start: ColdStartDiscovery | null;
  live_activity: LiveActivity | null;
}
```
*(WS `board_updated` and `activity_updated` also include updated `node_freshness` and `head_commit` so UI stays 100% reactive.)*

### 5.3 New & Updated MCP Tools (`server/src/tools.ts`)
1. **NEW `upsert_nodes`**:
   - Args: `{ board_id?: string, title?: string, description?: string, view_mode?: 'architecture' | 'tree', parent_board_id?: string | null, parent_node_id?: string | null, nodes?: Array<PartialNodeInput & { id: string, title: string, anchors?: CodeAnchor[] }>, edges?: PipelineEdge[], remove_node_ids?: string[], remove_edge_ids?: string[] }`
   - Creates board if missing, or merges nodes/edges by `id` without wiping untouched nodes or `human_notes`! Stamps `verified_at_commit = headCommit` on upserted nodes and validates `anchors` (returning warnings in tool result if any anchor fails resolution).
2. **NEW `check_drift`**:
   - Args: `{ board_id?: string }`
   - Zero-LLM drift report returning `{ project_name, project_dir, head_commit, stale_nodes: [...], missing_nodes: [...], ok_count }` so Agents can verify and patch affected nodes after code changes.
3. **`sync_pipeline` & `get_pipeline_context` upgraded**:
   - `sync_pipeline` accepts `anchors?: CodeAnchor[]` on nodes and `kind?: EdgeKind` on edges, stamps `synced_at_commit = headCommit`.
   - `get_pipeline_context` includes `anchors`, `freshness` (`state`, `reason`, `resolved_anchors` with `focus_line` & `match_lines`), and `human_notes`.
4. **NEW MCP Prompt `map_entry_flow`**:
   - Standardized prompt template guiding any MCP client Agent to trace a given entry (`entry_path`, `entry_label`) into a `view_mode: 'tree'` board using `upsert_nodes` with verified `CodeAnchor[]` and typed `branch` / `flow` / `merge` edges.

---

## 6. V0.6 Frontend UX Contract (`web/`)

1. **Clean, Honest Header (`BoardHeader`)**:
   - **Project Switcher Dropdown** (top-left): lists all registered `projects` (marking `示例 · 只读` on `demo`, showing `stale/missing` count pills if > 0) + an **「接入本地项目路径…」** quick input inside the dropdown calling `POST /api/projects/active { project_dir }` so users never have to return to terminal to switch repos!
   - **Global Search Trigger / Input (`⌘K` or `/`)**: searches errors, triggers, actions, events, symbols, and files via `GET /api/search?q=...`; selecting a hit navigates straight to the board + node (or opens the Cold-Start `path:line` directly in `CodePreview`!).
   - **Quiet Status Summary**:
     - **REMOVE** `本层接管 N` and the 4-state `待处理 / 进行中 / 已阻塞 / 已完成` counter bar completely!
     - Show a single quiet pill **only when actionable**: e.g. `⚠ N 处代码已改待核对` / `N 处定位失效`, plus the upgraded `ActivityRadar` (only pulsing when an actual `edit/write` event is live or `dirty_files > 0`; connection badge shown quietly / highlighted only when reconnecting/disconnected).
2. **Unified 3-Pane Workspace (Replacing the broken edge-blind Miller Columns)**:
   - **Left Pane (`OutlineSidebar`)**: Always available (collapsible) project skeleton showing root boards & nested drill-down boards. Shows subtle badge only for `未提交改动`, `正在编辑`, `待核对 (stale)`, or `定位失效 (missing)` — **zero green `已完成` dots**!
   - **Center Pane (`FlowWorkspace`)**:
     - **Case A — Empty Real Project (`Object.keys(boards).length === 0`)**: Renders the **Cold-Start Discovery View** (`已识别真实业务入口与报错索引 · 行为路径尚未梳理`):
       - Filterable cards of real discovered `entries` (HTTP routes, Feishu/Webhook events, CLI commands, UI pages with `path:line`) and `error_literals` (with occurrence counts!).
       - Clicking any entry or error literal previews its exact source lines in the Right Workbench immediately; clicking **「复制 AI 梳理此入口指令」** copies a ready-to-paste `upsert_nodes` mapping prompt for that entry!
     - **Case B — `view_mode === 'architecture'` Board**:
       - Clean layered architecture overview cards WITH visible inter-module call/dependency relationships (`edges` with `label` / `kind`), anchor file counts, freshness badge (if `stale`/`missing`), and 1-click **`展开内部行为路线 ›`** on drillable modules. Does NOT force-open an AI task prompt before the user selects a node.
     - **Case C — `view_mode === 'tree'` Board (Edge-Driven Conditional Flow Spine)**:
       - **MUST consume `board.edges`** (topological traversal from root entry nodes):
         - Renders sequential `flow` steps vertically with clear transition labels (`↓ 点击读取预览`).
         - **Conditional / Parallel Branches (out-degree > 1)**: renders outgoing branches **as explicit parallel branch lanes / fork cards** labeled with each edge's condition (`[分支: 通过]` | `[分支: 404 私有或不存在]` | `[分支: 超 25MB]`, or AuditBot `[确认开测]` | `[确认回归]` | `[点击归档/预览]`), **NEVER** flattened into a misleading 1→2→3 sequential list!
         - **Convergence (in-degree > 1)**: renders explicit `↳ 汇入：<目标节点>` chips without duplicating target subtrees.
         - **Independent / Side-Trigger Roots** (secondary roots or off-spine guards like `修改链接后的陈旧预览保护` or `普通群聊 → 静默忽略`): rendered in a clearly separated **`并列入口 / 旁路保护`** section!
       - Includes an optional **`拓扑预览`** toggle for users who want to inspect the visual React Flow diagram (with clean cards free of green `done` lamps).
3. **Right Pane (`NodeInspector` 2.0 — Code & Scoped Handoff First)**:
   - **Header & Evidence Status**: Node `kind` badge (e.g. `异常返回` instead of contradictory `报错 + 已完成`), breadcrumb, freshness banner (`代码已改 · 待核对` + **「标记已核对」** button calling `POST .../verify`, or `定位失效` warning), and honest live activity (`未提交改动 · N 文件` or `● claude 正在编辑 ...`, zero guessed agent lists!).
   - **Trigger → Outcome & Clickable Error Cases**: Clicking any `error_case` passes its `message` (`text`) to `CodePreview` so the source viewer jumps straight to the line defining/throwing that exact error message!
   - **`CodePreview` 2.0 (Direct Line Jump & Shared Impact Banner)**:
     - Fetches `GET /api/file?path=...&around_line=...&text=...&symbol=...` from `resolved_anchors` (does NOT mix historical `detail.files_changed`).
     - Highlights `focus_line` and auto-scrolls it into center view; displays `start_line–end_line / 共 line_count 行` + 1-click `复制 path:line`.
     - When `matches.length > 1` or `shared_nodes.length > 0`, shows a prominent **影响范围提醒**: e.g. `⚠ 此文本在当前文件命中 6 处（第 8, 174, 229, 242, 254, 257 行）· 关联 6 个地图分支` with clickable line chips to jump between every occurrence!
   - **Scoped `HandoffBox` (Replacing `AiCommandBox`)**:
     - If `is_demo` -> shows `当前为独立只读示例，切换至真实本地项目后可生成改造交接包` (no copy button!).
     - If all anchors are `missing` -> switches button to `复制定位修复排查指令` (never pretends to be a verified code edit command!).
     - Otherwise: optional scope selector (`整个节点` vs a specific `error_case`), 1-sentence modification input, explicit checkboxes if any saved `human_notes` exist (never silently swapping or dumping unselected notes!), collapsible preview of the exact Markdown task packet (containing verified `project_dir`, branch path, `path:line` anchors, shared-reference warning, requirement, and verification steps), **「复制本次任务包」** button (zero-MCP friction), and optional **「存为备忘」** button.
