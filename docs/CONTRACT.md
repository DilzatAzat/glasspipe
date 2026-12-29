# Glasspipe Interface Contract (V1.0 — Full-Width Spatial Architecture Map, Progressive Branch Tree, Project Blueprinting & Cross-Client AI Request Loop)

This document is the single source of truth shared between `server/`, `web/`, and `skills/glasspipe/`.

## Product Purpose (Two Core Engineer Scenarios)
Glasspipe serves developers and company engineering teams in two connected scenarios:
1. **Understand Existing Projects Fast (快速看懂项目 & 验收 AI 改动)**: Open any repository to see a clean, full-width spatial architecture map (`"<Project> 是怎么工作的？"`), click `+N` on any module to progressively expand its interactive branch tree (`"<Action> 后，会发生什么？"`), inspect verified code lines or live `git diff`, and see exactly which branches an AI agent just modified.
2. **Clarify & Blueprint New Project Frameworks (梳理新项目/新功能框架 → 指哪打哪落地)**: Before or during development, engineers and AI agents sketch modules and branch flows (`planned` blueprint nodes without code yet), refine the framework visually, and mark any node/branch for AI to implement or modify.

**UI Language Rule**: Eliminate internal plumbing jargon (`锚点`, `11 处待核对`, `定位失效`, `扫描发现`, `分支续接`, `任务包`, `存为备忘`) from user-facing UI.

---

## 1. Schema Upgrades (`server/src/types.ts` & `web/src/pipeline.ts`)

All V0.6 endpoints and fields remain backward-compatible, with the following V1.0 additions:

### 1.1 Blueprint / Planned Node Support (`FreshnessState` & `PipelineNode`)
```ts
export type FreshnessState = 'ok' | 'stale' | 'missing' | 'unverified' | 'planned';
```
- `PipelineNode` adds optional `planned?: boolean` (and optional `short_title?: string` if a concise card label is provided).
- **`freshness.ts` rule for `'planned'`**:
  - If `node.planned === true` OR (`effectiveAnchors(node).length === 0` and `!is_demo`), `NodeFreshness.state` MUST be `'planned'` with `reason: '规划中 · 尚未绑定源码'` (NEVER `'missing'`!).
  - When `upsert_nodes` or `sync_pipeline` later attaches valid existing `anchors` (and `planned` is omitted or `false`), the node transitions automatically from `'planned'` to `'ok'`!

### 1.2 Explicit Guard / Side-Action Edge Kind (`EdgeKind`)
```ts
export type EdgeKind = 'flow' | 'branch' | 'merge' | 'call' | 'contains' | 'deploy' | 'guard';
```
- `'guard'` represents a side-trigger / invalidation / early-exit branch attached to a parent entry (e.g. `预览后修改链接 → 原预览失效` or `普通群聊消息 → 静默结束`), rendered with a dashed orthogonal side-branch below its source node.

### 1.3 Cross-Client AI Request Queue (`AiRequest`)
```ts
export type AiRequestState = 'open' | 'claimed' | 'review' | 'done';

export interface AiRequest {
  id: string;                      // Short human-friendly ID, e.g. "REQ-01", "REQ-02"
  project_id: string;
  board_id: string;
  board_title: string;
  node_id: string;
  node_title: string;
  /** Stable index when scoped to one specific ErrorCase; null when scoped to whole node. */
  error_case_index: number | null;
  /** Human-readable scope label, e.g. "只改这条 404 提示" | "实现该规划模块" | "整个步骤". */
  scope_label: string;
  /** Exact user-facing error message when scoped to an ErrorCase. */
  target_message?: string | null;
  /** Natural-language modification or implementation instruction from the engineer. */
  instruction: string;
  anchors: CodeAnchor[];
  state: AiRequestState;
  claimed_by?: string | null;      // e.g. "claude" | "codex" | "cursor"
  result_summary?: string | null;  // Summary written by AI via complete_request
  /** Git HEAD commit captured when the request was created/claimed so review diffs survive post-commit upsert_nodes. */
  base_commit?: string | null;
  /** Repo-relative paths reported by AI on complete_request. */
  files_changed?: string[];
  /** Monotonic revision starting at 1, incremented on every mutation. */
  revision: number;
  created_at: string;
  updated_at: string;
}
```
- Stored per real project in `<state_root>/projects/<project_id>/requests.json` (never pollutes the target repo!). Demo project (`is_demo: true`) rejects writes with `403`.

### 1.4 Upgraded `SnapshotPayload` (`GET /api/boards` & WS `snapshot` / `board_updated`)
Adds three fields to `SnapshotPayload`:
```ts
export interface SnapshotPayload {
  // ...all existing V0.6 fields (version, project_id, project_name, project_dir, is_demo, head_commit, projects, boards, node_freshness, cold_start, live_activity)...
  requests: AiRequest[];           // Active & recent requests for this project (newest first, up to 50)
  mcp_connected: boolean;          // True if >= 1 MCP session has connected/interacted with this server process
  mcp_clients: string[];           // Known MCP client names seen (e.g. ["claude-code", "codex", "cursor"])
}
```
*(WS `board_updated` and a new WS message `{ type: 'requests_updated', project_id, requests, projects, timestamp }` keep `requests` live across all tabs!)*

---

## 2. New HTTP Endpoints (`Port 3100`)

1. **AI Request Queue REST API** (all accept `?project_id=<id>` and return `409` if mismatched with active project; `403` on `demo`):
   - `GET /api/requests[?project_id=...]` -> `{ project_id, requests: AiRequest[] }`
   - `POST /api/requests[?project_id=...]` with `{ board_id, node_id, error_case_index?: number | null, scope_label: string, target_message?: string | null, instruction: string }` -> `201 Created`: `{ request: AiRequest, requests: AiRequest[] }`
   - `PATCH /api/requests/:requestId[?project_id=...]` with `{ state?: 'open' | 'done', instruction?: string, expected_revision?: number }` -> `200 OK`: `{ request: AiRequest, requests: AiRequest[] }` (`409` on stale `expected_revision` or disallowed state transition; reopening to `'open'` clears `claimed_by`, `result_summary`, and `files_changed`)
   - `DELETE /api/requests/:requestId[?project_id=...]` -> `200 OK`: `{ deleted: true, requests: AiRequest[] }`

2. **Safe Git Diff Endpoint (`GET /api/diff`)**:
   - `GET /api/diff?path=<repo-relative-path>[&base=<commit>][&project_id=<id>]` -> `200 OK`:
     ```ts
     export interface FileDiffResponse {
       path: string;
       base_commit: string | null;
       has_changes: boolean;
       truncated: boolean;
       diff: string;               // Unified git diff (working tree vs base_commit or HEAD), max 300 lines / 120 KB
       stats: { additions: number; deletions: number };
     }
     ```
   - Confined via the exact same `ProjectFiles` security sandbox (rejects `..`, symlinks escaping `project_dir`, and sensitive secret files `.env*`, `*.pem`, `*.key`, etc. with `403`). If the repo is not a git repo or file has no diff, returns `{ path, base_commit: null, has_changes: false, truncated: false, diff: "", stats: { additions: 0, deletions: 0 } }`.

---

## 3. Upgraded MCP Tools & Prompts (`server/src/tools.ts`)

1. **Zero-Labor Mapping & Blueprinting Tools / Prompts**:
   - **`get_cold_start_context` (NEW read-only MCP tool)**: returns active `project_name`, `project_dir`, `head_commit`, `packages`, discovered `entries`, and `error_literals` so an Agent asked to *"画出这个项目的框架图"* gets high-signal repo landmarks in 1 call without blind-grepping!
   - **`map_project` (NEW MCP Prompt)**: guides any Agent to call `get_cold_start_context`, read key entry files, and build:
     - Root `live` architecture board (`6–10` clean functional blocks with human-readable titles, responsibilities, call/deploy `edges` with concise action verbs like `发请求`, `读写记录`, `存文件`, and verified `CodeAnchor[]`).
     - `1–3` key `view_mode: 'tree'` child boards for core user/event flows (`入口 → 判断 → 成功/报错结果`, using `kind: 'guard'` for side-actions), followed by `check_drift` self-verification.
   - **`design_blueprint` (NEW MCP Prompt)**: guides an Agent helping an engineer **plan a new project or feature** to sketch clean `planned: true` architecture modules and interactive branch trees (`view_mode: 'tree'`) first so the engineer can review and adjust the visual framework before code generation!
2. **AI Request Queue MCP Tools & Prompt** (all MCP tools accept optional `project_id?: string` to pin operations across multi-step sessions even if the active browser project changes):
   - **`list_requests({ project_id?, state?: 'open' | 'claimed' | 'review' | 'done' })`**: lists queued map requests (all unfinished `open/claimed/review` requests are always returned; `done` history fills up to 50).
   - **`claim_request({ project_id?, request_id?: string, agent?: string })`**: atomically claims a specific `open` request (or the oldest `open` request when `request_id` is omitted; rejects if already `claimed`), records current git `HEAD` as `base_commit`, matches target error by `target_message`, and returns `project_id`, `project_dir`, full node context, `anchors` with `focus_line` & `shared_nodes`, and `instruction`.
   - **`complete_request({ project_id?, request_id: string, summary: string, files_changed?: string[], expected_revision?: number })`**: sets `state: 'review'`, `result_summary`, and `files_changed`, lighting up `"AI 已改完回报 · 等你确认"` on the map; the engineer clicks `"确认通过"` (`PATCH` -> `'done'`) or `"还要再改"` (`PATCH` -> `'open'`).
   - **`glasspipe_next` (NEW MCP Prompt)**: 1-command prompt so users in Claude Code / Cursor / Codex can invoke `/glasspipe:glasspipe_next` (or say *"处理我在地图标的那处"*) to claim, execute, update affected nodes via `upsert_nodes`, and call `complete_request`!
3. **MCP Client Presence Tracking**:
   - In `mcpHttp.ts` / `tools.ts`, capture `server.server.getClientVersion()` (or initialize request `clientInfo.name`) on MCP session initialization so `mcp_connected` and `mcp_clients` accurately reflect connected AI tools!

---

## 4. V1.0 Visual & Interaction Contract (`web/` — Matching Approved Concept Mockups `01` & `02`)

### 4.1 Layout & Chrome (Full-Width Map First)
- **Top Bar (`56–60px`)**:
  1. Optional **`目录`** icon button (toggles slide-over project outline drawer; **closed by default** so the map gets 100% width!).
  2. **Glasspipe Brand + Project Switcher (`skill-platform ▾`)** with inline `"连接本地项目目录…"` input and `"Glasspipe 示例 (只读)"`.
  3. **Centered Search Pill (`🔍 搜功能、粘贴报错原文或输入文件名   ⌘K`)**: merges duplicate node+error hits on the same error anchor into clean human result rows (`原文` + `上传 › GitHub › 读取预览` + `file:line`).
  4. **Right Quiet Action Area**:
     - When AI is actively editing (`is_live` edit/write) or a request is in `review`/`claimed`, or recent changes exist: subtle purple pill e.g. `⚡ Codex · 12 秒前编辑关联文件` or `🟣 1 处改动待你确认` (clicking opens activity/change popover or jumps straight to the changed branch!).
     - `⋯` More menu (houses secondary utilities like `"重新扫描代码线索"`, `"切文字大纲模式"` for accessibility/small screens, connection status).
- **Right Detail Drawer (`380–430px`)**:
  - **Closed by default** when viewing a board overview! Opens smoothly ONLY when a user selects a specific leaf/result node, clicks `"查看详情 / 提要求"` on a step node, or jumps via `⌘K` search. `Esc` closes the drawer first, then navigates back one level.

### 4.2 Distance 1 — System Architecture Map (`view_mode !== 'tree'`, Reference: `01-system-map.png`)
- **Natural Headline**: **`<Project Title / Name> 是怎么工作的？`** + 1-line human guide subtitle.
- **Spatial Left-to-Right Orthogonal Graph**:
  - Renders the board's modules (`6–12` cards) arranged cleanly left-to-right by flow rank / architectural role (`入口/客户端` → `网关/路由` → `核心服务` → `存储/外部/部署`), at **100% readable typography (`16–17px` semi-bold title + 1-line concise subtitle)** — NO tiny 54% zoom!
  - **Orthogonal Rounded Connectors**: solid `#758899` lines with directional arrowheads and crisp verb labels above the segment (`发请求`, `转交`, `存文件`, `存记录`); **dashed lines** for `kind === 'deploy'` or `'guard'` (`发布部署`).
  - **Card Affordances**:
    - Modules with `child_board_id` display a clean blue **`+N`** pill (count of direct entry options/steps in the child board). Clicking the card drills smoothly into that child flow!
    - Modules with `freshness.state === 'planned'` display a clean blueprint dashed border + `规划中` tag.
    - Modules with pending AI `review` requests or live AI edits wear a subtle purple badge (`AI 刚改过` / `处理中`).
- **Bottom Guided Action Bar**:
  - If there is an `AiRequest` in `'review'` (or live AI edit): purple callout bar **`<Agent> 报告修改完成 · <节点名> · [顺着框架看影响 →]`**.
  - Else if the project has at least one drillable behavior route: friendly onboarding bar **`试走一条真实路线：首页 → 上传 Skill → 从 GitHub 导入 → 读取预览`** with primary button **`[看 N 种结果 →]`** jumping directly into that flagship branch tree!

### 4.3 Distance 2 — Progressive Orthogonal Branch Tree (`view_mode === 'tree'`, Reference: `02-branch-tree.png`)
- **Clickable Breadcrumb**: `← 项目地图 / 网页端 / 首页 / 上传 Skill / 从 GitHub 导入`
- **Natural Question Headline**: e.g. **`<入口动作> 后，会发生什么？`** (derived cleanly from root/focus trigger or board title).
- **Focused Left-to-Right Orthogonal Tree**:
  - **100% readable font size**: shows the entry card → transition label (`点读取预览`) → decision/step card (`◇ 检查链接 · 6 种结果 −`) → **single shared rounded vertical trunk** fanning horizontally into clean outcome/branch cards:
    - `outcome`: green check icon `✓` + concise title
    - `error`: red alert icon `!` + concise title + count/code badge (`404`, `3 条`)
    - `branch` / `decision`: amber diamond icon `◇` + `+N` / `−` collapse toggle! Clicking `+N` expands that branch's children smoothly while collapsing unrelated distant subtrees so the screen never turns into spaghetti!
    - `action` / `page` with `child_board_id`: `+N` pill drilling seamlessly into the deeper sub-tree while preserving the full breadcrumb trail!
    - `planned` nodes: clean dashed blueprint card (`规划中`) so teams designing new flows see planned branches clearly!
  - **Side-Guards / Parallel Triggers** (secondary roots or `edge.kind === 'guard'` / bypass branches like `预览后修改链接 → 原预览失效` or `普通群聊 → 静默忽略`): connected from the parent entry via a **dashed orthogonal elbow connector below the main trunk** (`╌╌ 预览后修改链接 ╌╌▶ [↺ 原预览失效]`) — ZERO `"分支续接"` text chapters!
  - **Active Lineage Highlight**: selecting any outcome/branch highlights the entire path from entry → decision → selected card in `2.5px` `#2056C9` blue!

### 4.4 Right Detail & AI Handoff Drawer (Reference: `02-branch-tree.png` Right Pane)
Everything needed fits in the **first viewport without scrolling**:
1. **Outcome / Module Header**:
   - Error branch: `! 404 · 用户会看到` + large crisp error quote. If the node holds multiple `error_cases` (e.g. `3 条`), renders clickable pills/rows so the user explicitly picks one error or `"全部 N 条"` — **unifying card click and `⌘K` search click to the exact same scope rules!**
   - Normal / Planned node: trigger, expected outcome, responsibility.
2. **Compact 1-Line Source & Diff Bar**:
   - For code-backed nodes: `</> github-import.ts:8` + **`看原文 >`** (toggles inline line-focused `CodePreview` with shared-reference line chips `[L8] [L174]...`) + when `dirty` or `stale` or `review`: **`看改动 diff >`** (fetches `GET /api/diff` and renders clean green/red unified diff lines!).
   - For `planned` nodes: `📐 规划蓝图节点 · 尚未绑定代码文件`.
3. **Honest AI Activity / Request Status**:
   - If an `AiRequest` exists on this branch: shows live status pill (`已标记 · 等待 AI 领取` → `⚡ claude 已领取处理中` → `🟣 AI 已回报：<result_summary>` with **`[确认通过]`** & **`[还要再改]`** buttons!).
   - If file was recently edited: `Codex 近期编辑了这个文件` (noting `同文件关联 N 处` when shared, never falsely claiming all N branches changed!).
4. **「想改哪里？」（对 `planned` 节点显示「让 AI 实现这里」）**:
   - Scope selector pill (`🎯 只改这条 404 提示` vs `整个步骤`)
   - Clean natural-language textarea
   - **Dual Action**:
     - If `!is_demo`:
       - When `mcp_connected` is true: Primary **`标记给 AI`** (`POST /api/requests`, immediately queued for `/glasspipe:glasspipe_next` or `"处理我在地图标的那处"`) + Secondary **`复制要求`**.
       - When `mcp_connected` is false: Primary **`复制修改要求给 AI`** (honest feedback: `"已复制，粘贴到 AI 对话即可；或点右侧标记进待办队列"`) + Secondary **`标记进队列`**.
     - If `is_demo`: clean read-only notice `"当前为内置示例（只读），切到你的本地项目即可标修改或梳框架"`.

### 4.5 Welcoming 2-Scenario Empty State (When a Real Project Has `0` Boards)
Instead of V0.6's raw regex table (`扫描发现 GET /healthz`), a brand-new project displays a clean, friendly **Team Onboarding & Blueprint Welcome Screen**:
- Headline: **`欢迎接入 <project_name>，你想先做什么？`** (with reassuring subtext: `已在本地识别 N 个代码入口与 M 条报错线索，不会自动改动你的业务代码`).
- **Two clear cards side-by-side**:
  1. **看懂已有代码 · 自动生成项目框架图**:
     - Shows live MCP connection pill (`● 已连接 Claude Code / Cursor` or 1-click copy of `claude mcp add --transport http glasspipe http://localhost:3100/mcp` / Codex / JSON config).
     - Gives **1 single sentence** to paste/say to AI: **`用 Glasspipe 画出这个项目的整体框架和核心流程`** (1-click copy; plus `"没配 MCP？复制单次整仓建图提示词"` collapsible fallback — **NEVER** making the user copy 33 endpoints one by one!).
  2. **构思新项目 / 新功能 · 先和 AI 梳理框架蓝图**:
     - Gives **1 single sentence** to say to AI: **`我想在 Glasspipe 先梳理一下我们要做的 [功能/系统] 框架和分支流程，先画蓝图暂不写代码`** (powered by `design_blueprint` prompt & `planned: true` nodes!).

---

## 5. V1.1 Addendum — Two Dimensions (`用户全流程` + `系统架构`), State-Machine Semantics & White-Box Glass Trace

Every project is understood along **two complementary dimensions**:
1. **`用户全流程` (`dimension: 'journey'`, default landing view when present)**: Starting from human instinct (`打开首页` / `在飞书发消息`), unfolds Level-1 visible entry actions/triggers → Level-2 pages/modals/cards → Level-3 concrete success & failure outcomes, turning the black box into transparent glass.
2. **`系统架构` (`dimension: 'architecture'`, 1-click switch)**: Shows how frontend, backend gateway, core services, database, object storage, external APIs, and cloud deployment connect together.

### 5.1 Backward-Compatible Schema Additions (`server/src/types.ts` & `web/src/pipeline.ts`)
```ts
export type BoardDimension = 'journey' | 'architecture';
export const BOARD_DIMENSIONS = ['journey', 'architecture'] as const;

export type StateEffect = 'navigate' | 'return' | 'inline' | 'silent';
export const STATE_EFFECTS = ['navigate', 'return', 'inline', 'silent'] as const;

export interface TraceStep {
  /** Stage tag, e.g. "前端界面" | "飞书入口" | "接口路由" | "意图判断" | "核心服务" | "数据存储" | "外部服务" | "用户看到". */
  stage: string;
  /** Concise human-readable description of what happens at this step. */
  title: string;
  /** Optional extra detail (HTTP route, card type, condition, DB table, etc.). */
  detail?: string;
  /** Optional reference to one of `node.anchors[].id` so clicking opens CodePreview at that exact code line. */
  anchor_id?: string;
}
```
- `PipelineBoard` adds optional `dimension?: BoardDimension`.
  - Root convention: `board_id: "journey"` (`dimension: "journey"`, `view_mode: "tree"`) for **用户全流程**; `board_id: "live"` (`dimension: "architecture"`, `view_mode: "architecture"`) for **系统架构**.
  - Legacy boards without `dimension` continue to work: `board_id === 'journey'` infers `'journey'`, otherwise `'architecture'` for root architecture boards.
- `PipelineNode` adds optional:
  - `state_effect?: StateEffect` (`'return'` = global state-machine return like Logo → Home; `'inline'` = in-place UI toggle like dark/light theme; `'silent'` = quiet ignore/no-op; `'navigate'` = normal step).
  - `return_target?: string` (e.g. `"首页"`, `"待命"`, used when `state_effect === 'return'`).
  - `trace?: TraceStep[]` (ordered behind-the-scenes white-box steps for the right drawer).

### 5.2 Server / MCP / Search / Seed Contract (`server/`)
1. `sync_pipeline` and `upsert_nodes` accept and persist `dimension` on boards and `state_effect`, `return_target`, `trace` on nodes (strict Zod validation with `.trim().min(1)` on required strings; partial `upsert_nodes` omits keep existing values, while explicit `dimension: null`, `state_effect: null`, `return_target: null | ""`, `trace: []` clear them).
   - Within a single node, normalized `anchors[].id` values must be unique; every `trace[].anchor_id` must match an anchor id on the same node, otherwise the entire write rejects and rolls back atomically. `update_node` modifying `module_path` also enforces this invariant so trace steps never become dangling.
2. `server/src/search.ts` also indexes `node.trace[].title` and `node.trace[].detail` (clipped around the match while preserving the `stage · ` prefix; unbound steps return the node hit without borrowing an unrelated anchor).
3. `map_project` & `design_blueprint` MCP prompts + `skills/glasspipe/SKILL.md` + `README.md` guide Agents to draw **both** dimensions (`journey` root tree + key Level-2/3 child trees with `state_effect` and `trace`, AND `live` system architecture board).
4. `server/src/seed.ts` (built-in read-only `demo` project) includes BOTH `journey` (`dimension: 'journey'`, `view_mode: 'tree'`) and `live` (`dimension: 'architecture'`, `view_mode: 'architecture'`), showcasing `state_effect` (`return`, `inline`, `silent`) and `trace` steps.

### 5.3 Web Dual-Dimension & White-Box UI Contract (`web/`)
1. **Top Dimension Switcher (`用户全流程` | `系统架构`)**:
   - Rendered cleanly at the top of `<main>` whenever the project has at least 1 board (also updates breadcrumbs root label to `用户全流程` or `系统架构`).
   - When a project has a `journey` root board, **`用户全流程` is the default active dimension** on project load; switching to **`系统架构`** opens `live` (the architecture root).
   - If the user clicks the other dimension when it hasn't been drawn yet, displays a clean 1-card empty prompt with the exact 1-sentence instruction to copy/tell AI (no broken empty page).
2. **Journey Tree Readability & State-Machine Badges (`MapView.tsx` / `model.ts` / `App.tsx`)**:
   - On a `journey` root board, headline reads **`<Project> 怎么用？从入口到结果的全部流程`** (drilled child trees keep **`<动作>后，会发生什么？`**).
   - Level-1 cards on `journey` trees display a concise 1-line subtitle (from `spec.responsibility` / `outcome` / `trigger`) so every button/command is self-explanatory.
   - State-machine visual badges on cards:
     - `state_effect === 'return'`: `↺ 回到<return_target || '首页'>` pill + return icon.
     - `state_effect === 'inline'`: `⟳ 原地生效` pill + toggle/refresh icon.
     - `state_effect === 'silent'`: muted dashed card style (`静默忽略`).
3. **White-Box Glass Trace Timeline (`NodeInspector.tsx`)**:
   - When `node.trace?.length` is present, renders a vertical numbered **「黑盒透视 · 幕后经过这几步」** section inside the Right Drawer.
   - Each step displays its `stage` badge, `title`, optional `detail`, and — if `anchor_id` matches one of `node.anchors` — a clickable code chip (`file:line`) that opens/focuses `CodePreview` directly on that step's exact anchor!
   - Nodes without `trace` keep the clean V1.0 drawer layout unchanged.

---

## 6. V1.2 Addendum — Harness Runtime White-Box (`运行白盒` Live Run Overlay & Tool-Call Transparency)

Static maps (`用户全流程` + `系统架构`) show the rails and switches. V1.2 adds the **runtime transparent train** on top of those rails: live & replayable Harness execution runs showing every tool invocation (`MCP` / `HTTP` / `CLI` / `Browser` / `LLM` / `File` / `Feishu` / `DB`), inputs/outputs, decision branch reasoning, duration, and cost.

### 6.1 Schema (`server/src/types.ts` & `web/src/pipeline.ts`)
```ts
export type RunStatus = 'running' | 'ok' | 'error' | 'cancelled';
export const RUN_STATUSES = ['running', 'ok', 'error', 'cancelled'] as const;

export type SpanStatus = 'running' | 'ok' | 'retry' | 'error' | 'skipped';
export const SPAN_STATUSES = ['running', 'ok', 'retry', 'error', 'skipped'] as const;

export type ToolKind = 'mcp' | 'http' | 'cli' | 'browser' | 'llm' | 'file' | 'feishu' | 'db' | 'other';
export const TOOL_KINDS = ['mcp', 'http', 'cli', 'browser', 'llm', 'file', 'feishu', 'db', 'other'] as const;

export interface RunSpan {
  id: string;                     // e.g. "SP-01"
  seq: number;                    // 1-based execution order
  stage?: string;                 // e.g. "飞书入口" | "意图判断" | "浏览器实测" | "接口调用" | "质检门禁"
  tool_kind: ToolKind;
  tool_name: string;              // e.g. "POST /v3/task", "Playwright.click", "Edit"
  title: string;                  // Human-readable action summary
  input_summary?: string;         // Secret-redacted key input
  output_summary?: string;        // Secret-redacted key output or error
  decision_reason?: string;       // Why this branch/tool was chosen
  status: SpanStatus;
  board_id?: string | null;       // Explicit or auto-matched via files[]
  node_id?: string | null;        // Explicit or auto-matched via files[]
  files?: string[];               // Repo-relative paths relevant to this step
  duration_ms?: number | null;
  cost_label?: string | null;     // e.g. "12 credits", "1.8k tokens"
  started_at: string;
  ended_at?: string | null;
}

export interface HarnessRun {
  id: string;                     // "RUN-01" or "session-<agent>"
  project_id: string;
  source: 'api' | 'mcp' | 'session';
  harness: string;                // e.g. "AuditBot E2E" | "Claude Code" | "Codex" | "Tripo Pipeline"
  title: string;
  trigger?: string;
  status: RunStatus;
  summary?: string | null;
  total_duration_ms?: number | null;
  total_cost_label?: string | null;
  spans: RunSpan[];
  started_at: string;
  ended_at?: string | null;
  updated_at: string;
}
```
- `SnapshotPayload` adds `runs: HarnessRun[]` (newest first, up to 30 persisted runs plus auto-synthesized local session runs).
- Persisted per real project in `<state_root>/projects/<project_id>/runs.json` (never writes into target repos). Demo project is read-only (`403` on writes) and provides 1 rich built-in example `HarnessRun`.
- New WS broadcast: `{ type: 'runs_updated', project_id, runs, timestamp }`.

### 6.2 HTTP & MCP API (`server/src/runs.ts`, `index.ts`, `tools.ts`, `projects.ts`)
- All text fields (`title`, `trigger`, `summary`, `input_summary`, `output_summary`, `decision_reason`) pass through `redact()` from `sessions.ts` before persisting or broadcasting so secrets never leak.
- **HTTP Endpoints** (all respect `?project_id=` `409` guard and `403` on `demo`; `session-*` runs reject writes/deletes with `400`):
  - `GET /api/runs[?project_id=...]` -> `{ project_id, runs: HarnessRun[] }`
  - `GET /api/runs/:runId[?project_id=...]` -> `{ project_id, run: HarnessRun }`
  - `POST /api/runs[?project_id=...]` (alias `POST /api/runs/start`) with `{ harness, title, trigger?, source? }` -> `201 { run, runs }`
  - `POST /api/runs/:runId/spans[?project_id=...]` with `{ span_id?, stage?, tool_kind, tool_name, title, input_summary?, output_summary?, decision_reason?, status?, board_id?, node_id?, files?, duration_ms?, cost_label? }` -> `201 { span, run, runs }`. Rejects recording to already finished runs (`409`). When `span_id` matches an existing span in the run, updates that span in place (e.g. `'running'` -> `'ok' | 'retry' | 'error'`); an unknown valid `span_id` creates a new span with that id (`span_id` rejects whitespace/control chars or secret-like tokens with `400`). `board_id` and `node_id` must be provided as a valid pair (single-sided returns `400`); when both are omitted and `files[]` is given, auto-matches the best board node via normalized anchor paths.
  - `POST /api/runs/:runId/finish[?project_id=...]` with `{ status: 'ok' | 'error' | 'cancelled', summary?, total_duration_ms?, total_cost_label? }` -> `200 { run, runs }` (auto-closes still-running spans as `'ok'` on ok finish or `'skipped'` otherwise with computed `duration_ms`; duplicate finish returns `409`).
  - `DELETE /api/runs/:runId[?project_id=...]` -> `200 { deleted: true, runs }` (`400` for auto-synthesized `session` runs)
- **MCP Tools** (all accept optional `project_id` to pin writes):
  - `start_run`, `record_span`, `finish_run`, `list_runs`
- **Auto-Synthesized Local Session Runs**:
  - When `live_activity.live_events` has Claude Code / Codex tool calls for the active project, `ProjectManager` synthesizes a `source: 'session'` `HarnessRun` per active agent (ordered chronologically, mapping tool action kinds to `ToolKind` and auto-linking `board_id`/`node_id` via `node_matches`) and merges them into `snapshot.runs` automatically with zero manual instrumentation.

### 6.3 Web UI Contract (`web/src/HarnessView.tsx`, `App.tsx`, `MapView.tsx`, `NodeInspector.tsx`)
1. **Top 3-Tab Switcher**: **`[ 用户全流程 ]` | `[ 系统架构 ]` | `[ 运行白盒 ]`** (with pulsing dot when any run has `status === 'running'`, or count badge when runs exist).
2. **Dedicated 「运行白盒」 View (`HarnessView.tsx`)**:
   - Two-pane layout: left run list (harness badge, status, step count, duration/cost, newest first) + right transparent glass-pipe execution timeline.
   - Each step displays `#seq`, colored `tool_kind` pill (`MCP 工具`, `HTTP 接口`, `CLI 命令`, `浏览器`, `大模型判断`, `文件读写`, `飞书交互`, `数据库`, `工具调用`), `tool_name`, `title`, optional `decision_reason` banner, status/duration/cost, expandable `输入 / 输出` payload, clickable **`在图上定位 →`** (jumps to `board_id`/`node_id` with run overlay active), and clickable **`看源码 >`** (on non-demo projects with `files[]`, expands `CodePreview`).
   - Header button **`在流程图上高亮路径 →`** jumps to the run's primary board with the live Run Overlay active.
   - Clean empty state with 1-click copy snippet showing how any Harness reports runs via HTTP/MCP + noting automatic Claude Code / Codex local session capture.
3. **Map Run Overlay & Drawer Runtime Section (`App.tsx`, `MapView.tsx`, `NodeInspector.tsx`)**:
   - When a run overlay is active on `用户全流程` or `系统架构`, displays a slim replay bar (`▶ 运行回放：<title> · <harness> · <N> 步 · [看完整轨迹] [退出回放]`) and lights up touched nodes on the map with execution order & status pills (`#1 ✓`, `#3 ⟳`, `#4 ●`, `#5 !`).
   - Clicking a touched node opens `NodeInspector` showing a **「本次运行实录」** section (tool kind, tool name, input/output, decision reason, status) right above the static white-box trace!
   - Strictly 0 occurrences of all 7 banned jargon terms across `web/src` and `web/dist`.

### 6.4 V1.2.1 Macro Work White-Box & Module Intervention Upgrade (宏观工作白盒 + 从模块干涉)
Engineers already see raw CLI commands in their terminal; Glasspipe MUST surface **macro work phases and touched business modules** rather than raw shell command logs, and let humans **intervene on any module directly**.

```ts
export type MacroPhaseKind = 'explore' | 'implement' | 'verify' | 'review' | 'execute' | 'other';
export const MACRO_PHASE_KINDS = ['explore', 'implement', 'verify', 'review', 'execute', 'other'] as const;

export type ModuleActivity = 'reading' | 'editing' | 'testing' | 'running' | 'retry' | 'error' | 'ok';

export interface TouchedModule {
  board_id: string;
  node_id: string;
  /** Human-readable module label (short_title || title). */
  title: string;
  dimension: BoardDimension;
  activity: ModuleActivity;
  span_count: number;
  /** True when matched by nearest directory fallback because no anchor covers the file yet; omitted for exact hits. */
  inferred?: boolean;
}

export interface MacroPhase {
  id: string;                 // "PH-01"
  seq: number;                // 1-based macro phase order
  kind: MacroPhaseKind;
  /** Clean human macro phase title — NEVER raw shell commands (e.g. "调研核心模块", "改造业务实现", "构建与测试验证"). */
  title: string;
  /** Concise action + count summary (≤ 16 code points, no repeated module names). */
  summary: string;
  status: SpanStatus;
  modules: TouchedModule[];
  span_ids: string[];
  duration_ms?: number | null;
  cost_label?: string | null;
  /** Full human-readable sentence (modules named, directory inference / unmapped file counts) for accessible detail & tooltip. */
  detail?: string;
}
```
- `HarnessRun` adds optional computed fields (V1.2.2 evidence-based):
  - `macro_summary?: string` — 1-line evidence-based conclusion (≤ 40 code points, never concatenates `→` phase chains, never claims pass without matching check evidence). Used directly as the primary headline in `工作白盒`.
  - `phases?: MacroPhase[]` — 1–5 clean macro phases for local `session` runs (full-command lexical classification via `shell.ts` before display redaction/truncation, stable session span IDs `SS-<sha1>`, per-file directory fallback with `inferred`) and 1–6 macro phases for `api`/`mcp` runs (merging adjacent same-kind stages when > 6).
  - `touched_modules?: TouchedModule[]` — deduplicated run-level list of business modules touched and their dominant activity.
- `check_drift` and `get_cold_start_context` add optional `unmapped_hot_files` (recently touched repo files with no map anchor coverage, sorted by touch count) so `map_project` prioritizes filling map gaps.
- **Web UX Rules**:
  1. Top 3rd tab label is **`工作白盒`**.
  2. Primary canvas of `HarnessView` is a **Horizontal Macro Phase Pipeline** (`① 调研现状 → ② 改造模块 → ③ 构建与测试`) with conclusion-first H1 (`macro_summary`), accessible `阶段详情` (`phase.detail`), and compact **「涉及模块」** action rows (`干涉此模块` / `请 AI 修复` / `提后续要求` by run status; read-only Demo shows `看位置` only).
  3. Raw underlying `RunSpan[]` (tool calls / CLI commands / payloads) are **collapsed by default** inside an accordion (`▸ 查看 N 条执行明细`) so primary UI stays 100% macro and noise-free.
  4. On `用户全流程` / `系统架构` maps, a single mutually-exclusive `WorkspaceBar` context slot (`显式回放 > 有效模块运行 > 90s 内完成 > 近期编辑 > 空`) replaces duplicated status banners, keeps canvas height invariant, and cleanly separates **AI 待办 / 待确认** in the top bar.

---

## 7. V1.3 Addendum — Single-Port Daemon, Multi-Tab Project Isolation & Global CLI (`入口生态第一阶段`)

> Frozen single source of truth shared between `server/`, `web/`, `cli/`, `scripts/`, and `skills/glasspipe/`.
> Supersedes the old global-active single-project assumption in daemon mode while keeping `mode: 'legacy'` isolated for backward-compatible tests (all §1–6 data semantics remain unchanged).

### 7.0 Core Invariants
1. **Explicit project selection**: `project_id` is an opaque routing key (never an authorization token). Daemon mode NEVER guesses a project from basename, most-recently-opened project, daemon `cwd`, or another browser tab.
2. **One write queue per canonical directory, zero repo pollution**: Each canonical realpath has at most one `BoardStore`/`RequestStore`/`RunStore` writer inside a state root (`PIPELINE_STATE_DIR || ~/.glasspipe`). Startup, resolve, subscribe, rescan, and upgrade NEVER write `.pipeline/` or any file into observed repositories.
3. **Pinned async chains**: Once a request/WS/MCP operation acquires `ctx`, all reads, writes, derives, errors, and broadcasts remain bound to that `ctx` until completion.

### 7.1 Single-Port Daemon, Static Hosting & Control IPC (`server/` & `cli/`)

1. **Server Module & Mode Split**:
   - `server/src/server.ts` exports `startServer(options: StartServerOptions): Promise<RunningServer>` (`RunningServer` exposes `{ port, host, instanceId, url, drain(): Promise<void>, close(): Promise<void> }`). Importing `server/dist/server.js` or `server/dist/index.js` MUST NOT auto-listen.
   - `server/src/main.ts` is the standalone daemon runner (`GLASSPIPE_MODE` defaults to `'daemon'`).
   - `server/src/index.ts` re-exports `startServer` and only auto-starts when invoked directly as main (`process.argv[1]` matches `index.js`), defaulting to `mode: process.env.GLASSPIPE_MODE === 'daemon' ? 'daemon' : 'legacy'` so existing legacy suites (`node server/dist/index.js`) run unmodified.
   - Version `GLASSPIPE_VERSION = '1.3.0'` (or package version passed into `startServer`) is injected into `/health`, MCP `serverInfo`, and `daemon.json`. Add `protocol: 1` and `state_schema: 1`; keep `SnapshotPayload.version: 1`.

2. **Host / Origin / Security Policy (`server/src/httpPolicy.ts`)**:
   - Production `daemon` mode binds loopback only (`127.0.0.1` default, rejects wildcard `0.0.0.0` / `::` unless explicitly `legacy`). Canonical generated URLs use `http://127.0.0.1:<port>`, while accepting `Host: localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>` matching the actual bound port. Ignore `X-Forwarded-*` headers.
   - Validate Host & Origin BEFORE reading request bodies for HTTP, OPTIONS, static, `/mcp`, and WS upgrade.
   - No `Access-Control-Allow-Origin: *` in `daemon` mode. Allowed origins are exact same-origin (`http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>`) plus explicit `devOrigins` (e.g., `GLASSPIPE_DEV_ORIGINS=http://localhost:5173`). Reject `Origin: null` and cross-site `Sec-Fetch-Site: cross-site` requests with `403`. When returning CORS headers for an allowed dev origin, set `Vary: Origin` and echo only the allowlisted origin.
   - Requests without `Origin` (CLI / curl / MCP stdio proxy) are trusted on loopback in single-user local mode.
   - Mutations with body require JSON (`Content-Type: application/json`), rejecting cross-site form submissions.

3. **Static Web Hosting (`server/src/staticWeb.ts`)**:
   - Routing order: Host/Origin policy → `/health`, `/mcp`, `/api/**`, `/ws` (plain HTTP GET `/ws` returns `426 Upgrade Required`) → static `GET`/`HEAD` (other methods on static return `405`).
   - Serves `webRoot` (resolved relative to package `import.meta.url`, never `process.cwd()`). Only `/` and `/index.html` return `index.html` (`Cache-Control: no-cache`); `/?project=<id>` resolves to `/` naturally without wildcard SPA fallback.
   - Rejects malformed percent-encoding, `..` traversal, symlinks escaping `webRoot`, hidden dotfiles, `.map` source maps, and directory listings (`404`/`403`).
   - Unknown `/api/**` returns JSON `404 { error, code: 'NOT_FOUND' }`. Missing static assets return `404`.
   - Security headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy` with `frame-ancestors 'none'` and script/connect restricted to `'self'` (allowing inline styles needed by React/XYFlow). Hashed assets (`/assets/*`) get `Cache-Control: public, max-age=31536000, immutable`; API responses get `Cache-Control: no-store`.

4. **Daemon Lifecycle, Locks & Control IPC (`server/src/daemon.ts` & `cli/src/daemon.ts`)**:
   - State root `PIPELINE_STATE_DIR || ~/.glasspipe` created with mode `0700`.
   - Metadata file `<stateRoot>/daemon.json` (`0600`):
     ```json
     {"pid":1248,"host":"127.0.0.1","port":3100,"version":"1.3.0","protocol":1,"state_schema":1,"instance_id":"uuid","started_at":"ISO8601"}
     ```
   - Control IPC: Unix domain socket `<stateRoot>/control.sock` (`0600`, or per-user named pipe on Windows) bound by the daemon after taking `<stateRoot>/daemon.lock`. Supported newline-delimited JSON commands:
     - `{ "cmd": "status" }` → `{ "ok": true, "state": "starting" | "ready" | "draining", "pid", "host", "port", "version", "protocol", "state_schema", "instance_id", "started_at", "ws_clients", "mcp_sessions", "projects_loaded" }`
     - `{ "cmd": "drain", "expected_instance_id": "<uuid>" }` → rejects mismatch with `{ "ok": false, "code": "INSTANCE_MISMATCH" }`; otherwise transitions state to `'draining'`, rejects new writes with `503 DAEMON_DRAINING` + `Retry-After: 2`, flushes all in-flight writes/derives/stores, stops watchers, closes WS with code `1012` (`Service Restart`), closes MCP & HTTP, cleans up `daemon.json` (only if `instance_id` matches) and `control.sock`, releases lock, and exits cleanly.
     - `{ "cmd": "stop", "expected_instance_id": "<uuid>" }` → same graceful drain & exit.
   - NO HTTP `/stop` endpoint. `GET /health` in `daemon` mode returns ONLY `{ ok, service: 'glasspipe', version, protocol, instance_id, port, state }` (`200` when `ready`, `503` when `starting` or `draining`), NEVER exposing filesystem paths.
   - Startup mutex `<stateRoot>/start.lock` serializes concurrent CLI `ensure` calls: re-check live instance inside lock → reuse if healthy & compatible → if running older compatible version, send `drain` (10s timeout, never `SIGKILL`) then spawn new version → otherwise spawn detached daemon (`shell: false`, rotating log in `<stateRoot>/daemon.log`, `unref()`) and wait up to bounded timeout for `ready`.
   - `EADDRINUSE`: only reuse if `GET /health` + `control.sock` prove it is our compatible daemon for this state root; otherwise report port conflict (exit code `4`) and suggest `--port`. Never auto-increment ports, never kill foreign processes, never send project paths to unknown services.

### 7.2 Multi-Project Isolation (`server/` & `web/`)

1. **Registry & Ownership (`server/src/projectRegistry.ts` & `server/src/projects.ts`)**:
   - `projects.json` uses `{ "schema": 2, "default_project_id"?: string, "projects": [{ "project_id", "project_dir" }] }`. On first migration from v1, reads `active_project_id` as `default_project_id`. Corrupted `projects.json` is NEVER silently overwritten as empty.
   - `resolve({ project_id?, project_dir? })`:
     - Canonicalizes `project_dir` via `realpathSync + statSync` (must be absolute existing directory; rejects relative paths, filesystem root `/`, `$HOME`, `stateRoot` and any descendant of `stateRoot` with `400 INVALID_SELECTOR` / `403 ACCESS_DENIED`).
     - Same canonical path / symlink is idempotent; distinct worktrees and distinct subdirectories register as separate projects (no implicit git-root walk-up).
     - Passing both `project_id` and `project_dir` only verifies existing mapping (mismatch → `409 PROJECT_MISMATCH`, no side-effect registration).
   - Zero repo write migration: if `<stateRoot>/projects/<id>/boards.json` does not exist and `<project_dir>/.pipeline/boards.json` exists (resolved inside `project_dir`), copy read-only once into `<stateRoot>/projects/<id>/boards.json` and record `imported_from` in `meta.json`. Never write to or delete `<project_dir>/.pipeline/boards.json`.
   - Default project resolution (when `GET /api/boards` or `/ws` omits `project_id`): explicit startup dir (if provided) → online `default_project_id` → first online registered real project → `demo`. Production daemon NEVER auto-registers its own npm install directory.
   - Hot path & background indexing: `resolve` does not block on `scanColdStart` or `loadSummaries()`. `acquire(id, reason)` loads stores immediately and runs `scanColdStart` in background (`index_state: 'loading' | 'ready' | 'failed'`), broadcasting a project snapshot when indexing finishes.
   - Ref-counted watchers & LRU eviction: first WS subscriber or MCP lease starts the project's single watcher; releasing the last ref starts a 30s grace timer (`PIPELINE_WATCH_GRACE_MS` override for tests) to stop polling; idle contexts with 0 refs and no in-flight writes/derives flush and evict after 10min (`PIPELINE_IDLE_EVICT_MS` override for tests).
   - Cross-worktree & nested-repo event isolation (`watcher.ts` & `sessions.ts`): separately registered sibling worktrees do not absorb each other's dirty files, active processes, or sessions; nested registered repos match by longest directory-segment boundary; un-attributable basename-only reports are omitted when multiple registered projects share the basename.

2. **REST API (`daemon` mode; `?project` is UI URL only, APIs use `?project_id`)**:
   - Unified error format: `{ error: string, code: ErrorCode, project_id?: string, retryable?: boolean }`.
     Standard codes: `PROJECT_REQUIRED` (400), `INVALID_SELECTOR` (400), `INVALID_INPUT` (400), `DEMO_READ_ONLY` (403), `ACCESS_DENIED` (403), `PROJECT_UNKNOWN` (404), `NOT_FOUND` (404), `METHOD_NOT_ALLOWED` (405), `PROJECT_MISMATCH` (409), `REQUEST_REVISION_CONFLICT` (409), `REQUEST_STATE_CONFLICT` (409), `OWNER_CONFLICT` (409), `RUN_FINISHED` (409), `RUN_LIMIT` (409), `UNSUPPORTED_MEDIA_TYPE` (415), `INTERNAL` (500), `PROJECT_OFFLINE` (503), `DAEMON_STARTING` (503), `DAEMON_DRAINING` (503), `REGISTRY_CORRUPT` (503).
   - Reject empty (`?project_id=`) or duplicate (`?project_id=a&project_id=b`) query params with `400 INVALID_SELECTOR`.
   - `POST /api/projects/resolve`: `{ project_dir }` or `{ project_id }` → `201` (created) / `200` (existing):
     `{ project_id, project_name, project_dir, is_demo, created, url }` (`url` = `http://127.0.0.1:<port>/?project=<encoded>`). Never broadcasts a global switch.
   - `GET /api/projects`: `{ default_project_id, active_project_id, projects: ProjectSummary[] }` where each `ProjectSummary` includes `online?: boolean` (offline projects remain listed with `online: false` so selectors can display/disable them).
   - `GET /api/boards[?project_id=p]`: returns `SnapshotPayload` + `{ instance_id, stream_id, seq, index_state }`. Omitting `project_id` resolves default project.
   - `POST /api/projects/active`: deprecated (`Deprecation: true`, `Link: </api/projects/resolve>; rel="successor-version"`). In `daemon` mode, resolves and returns that project's snapshot without mutating default or broadcasting globally.
   - All other project routes (`GET /api/activity`, `/api/search`, `/api/file`, `/api/diff`, `POST /api/projects/rescan`, `/api/requests[/:id]`, `/api/runs[...]`, deprecated `/notes` & `/verify`): **require `?project_id=p`** in `daemon` mode (missing → `400 PROJECT_REQUIRED`). `POST /api/projects/rescan` includes `{ seq, project_id, cold_start, freshness_summary }`. All project responses include `project_id`.

3. **WebSocket Isolation (`server/src/wsHub.ts`)**:
   - `GET /ws?project_id=p` binds one socket to one project permanently (omitting `project_id` pins default at connect time; invalid/unknown/offline rejects upgrade with HTTP 400/404/503).
   - Per-project subscriber map `Map<projectId, Set<TrackedSocket>>`. Joining & sending initial `snapshot` runs inside the project's publish queue; initial unicast and HTTP `GET /api/boards` do NOT increment `seq`.
   - Every broadcast (`snapshot`, `board_updated`, `activity_updated`, `requests_updated`, `runs_updated`) increments that project's monotonic `seq`, carries `{ project_id, instance_id, stream_id, seq, timestamp }`, and sends ONLY to that project's subscribers.
   - `lastSessionRuns` is keyed by `${project_id}:${stream_id}`; initial unicast never overwrites the diff baseline of existing subscribers; clearing all session runs broadcasts `runs_updated` with `[]` (or remaining persisted runs).
   - Slow clients exceeding buffered threshold close with `1013` (`Try Again Later`).

4. **MCP Isolation (`server/src/mcpHttp.ts` & `server/src/tools.ts`)**:
   - New tool `resolve_project({ project_dir?, project_id? })` returning `{ project_id, project_name, project_dir, is_demo, created, url }`.
   - `get_cold_start_context({ project_id?, project_dir? })` supports `project_dir` auto-registration & returns `url` alongside existing fields (waits briefly or reports `index_state: 'loading'` cleanly rather than pretending an indexing repo is empty; update `readOnlyHint: false` when registration may occur).
   - Optional pinned endpoint `/mcp?project_id=p` validates and pins `pinnedProjectId` for that session; conflicting explicit `project_id` fails with `isError: true` + `PROJECT_MISMATCH`.
   - Shared `/mcp` in `daemon` mode has NO `lastProjectId` and NO active-project fallback: project-scoped tools require explicit `project_id` (or `project_dir` on `resolve_project` / `get_cold_start_context`), returning `isError: true` + `PROJECT_REQUIRED` otherwise.
   - In `daemon` mode, a request carrying an unknown/expired `mcp-session-id` returns HTTP `404` JSON-RPC error requiring re-initialize (never degrades to anonymous stateless writes).
   - All 4 MCP prompts (`map_entry_flow`, `map_project`, `design_blueprint`, `glasspipe_next`) accept optional `project_id` and `project_dir`; when neither is given and session is unpinned, return a safe guidance template instructing the agent to call `get_cold_start_context({ project_dir: "<workspace_abs_path>" })` first — NEVER embedding another project's data.
   - Per-project MCP presence & leases: `mcpHttp.ts` tracks which projects each session touched; `mcp_connected` and `mcp_clients` are computed **per project** and released on session DELETE/close/sweep/evict/shutdown.

5. **Web Multi-Tab URL Isolation (`web/`)**:
   - `web/src/projectRoute.ts`: reads `new URL(location.href).searchParams.getAll('project')`. Empty → fetch default via `GET /api/boards`, `replaceState` to `/?project=<id>`, reuse snapshot, then connect `/ws?project_id=<id>`. Valid single value → direct `GET /api/boards?project_id=<id>` + `/ws?project_id=<id>`. Duplicate or empty-string value → show clean selector error view.
   - Switching projects in `BoardHeader` calls `POST /api/projects/resolve`, then `pushProjectUrl(res.project_id)` for THIS tab only (and supports standard `<a href="/?project=...">` links for opening another project in a new tab). `popstate` restores the tab's project. Never store active project in shared `localStorage`, cookies, or `BroadcastChannel`.
   - `web/src/transport.ts` abstracts `request`, `subscribe`, and `openSource` using same-origin relative URLs by default (with optional explicit `VITE_API_URL` / `VITE_WS_URL` override for standalone dev), throwing structured `ApiError`.
   - `web/src/useBoards.ts`: keyed on `routeProjectId`, maintains `generation`, aborts stale reads, closes stale sockets/timers, checks `project_id` on EVERY WS message including `snapshot`, enforces `(instance_id, stream_id, seq)` monotonicity (ignoring `seq <= seen`, triggering full re-hydrate on `seq` gap), uses `ApiError.code` (not message strings) for `409`/`404`/`503` handling, and uses `rescan`'s returned `seq` instead of fixed `350ms` sleep.
   - `web/vite.config.ts` proxies `/api`, `/health`, `/mcp`, and `/ws` (`ws: true` strictly on `/ws`, preserving Vite HMR) to `http://127.0.0.1:${process.env.PORT || 3100}`.
   - Copy snippets in `Welcome.tsx`, `HarnessView.tsx`, and `NodeInspector.tsx` use `window.location.origin`, include `?project_id=<encoded>` on every HTTP call, include `project_id` on MCP snippets, and show `glasspipe setup` / `glasspipe mcp` guidance. Zero occurrences of the 7 banned internal jargon terms.

### 7.3 Global CLI & Safe Setup (`cli/`, `scripts/`, `start.sh`, `skills/`)

1. **Release Packaging (`cli/package.json`, `scripts/build-release.mjs`, root `package.json`)**:
   - Root `package.json` adds `build:release`, `pack:cli`, `test:v13`.
   - `cli/package.json` (`name: "glasspipe"`, `version: "1.3.0"`, `type: "module"`, `bin: { "glasspipe": "./bin/glasspipe.mjs" }`) declares server runtime dependencies (`@modelcontextprotocol/sdk`, `ws`, `zod`) so an offline packed tarball runs standalone without source repo, Vite, or runtime `npm install`.
   - `scripts/build-release.mjs` builds `server`, `web`, and `cli`, copies `server/dist`, `web/dist`, `skills/glasspipe/SKILL.md`, and a static asset manifest into `cli/dist/` so `webRoot` resolves strictly via `import.meta.url`.

2. **CLI Commands (`cli/src/`)**:
   - `glasspipe [dir] [--no-open] [--json] [--port N]`: defaults to caller `cwd`; supports `--` separator, spaces, and non-ASCII paths. Validates directory → `ensureDaemon` → `POST /api/projects/resolve` → validates returned origin/id/port → opens `http://127.0.0.1:<port>/?project=<id>` via OS opener (`open`/`xdg-open`/`cmd`, `shell: false`, never shell-interpolated). `--json` prints a single JSON object `{ project_id, project_name, project_dir, url, version, instance_id, created }` to `stdout`; diagnostics go to `stderr`.
   - `glasspipe status [--json]`: never spawns daemon or registers projects; queries `control.sock` + `daemon.json` and reports `running | stopped | stale | conflict` + metadata/subscription counts (exit `0` running, `3` stopped, `4` stale/conflict).
   - `glasspipe stop [--json]`: never spawns daemon; sends `stop` over `control.sock` with `expected_instance_id`; idempotent success (`0`) when already stopped.
   - `glasspipe mcp`: stdio ↔ StreamableHTTP proxy using `@modelcontextprotocol/sdk` (`StdioServerTransport` + `StreamableHTTPClientTransport`). Ensures daemon is running on demand, preserves `clientInfo`, forwards `tools/list`, `tools/call`, `prompts/list`, `prompts/get`, and cancellation, keeps `stdout` strictly JSON-RPC, closes upstream MCP session on EOF without stopping the daemon, re-handshakes on daemon restart, never silently retries unknown-outcome writes.
   - `glasspipe setup [--client codex,claude,cursor,agy] [--dry-run] [--yes] [--json] [--undo <receipt>]`:
     - Detects installed clients (binary/app/existing user config only; shared `~/.agents/skills/` alone does not imply all clients are installed).
     - User-level config ONLY — strictly NEVER writes to current repository:
       - **Codex**: `${CODEX_HOME:-~/.codex}/config.toml` (`[mcp_servers.glasspipe]`) + `~/.agents/skills/glasspipe/SKILL.md`
       - **Claude Code**: `~/.claude.json` (`mcpServers.glasspipe` with `"type": "stdio"`) + `~/.claude/skills/glasspipe/SKILL.md` (preferring `claude mcp add --scope user --transport stdio` when available and safe)
       - **Cursor**: `~/.cursor/mcp.json` (`mcpServers.glasspipe`) + `~/.cursor/skills/glasspipe/SKILL.md` (no duplicate if shared `~/.agents/skills/glasspipe/SKILL.md` already matches)
       - **Antigravity**: `~/.gemini/config/mcp_config.json` (`mcpServers.glasspipe`, detecting legacy `~/.gemini/antigravity/mcp_config.json` as conflict rather than double-writing) + `~/.gemini/config/skills/glasspipe/SKILL.md`
     - Uses verified absolute executable path (`process.execPath` + stable absolute launcher `bin/glasspipe.mjs` with `args: ["mcp"]`, or verified absolute `glasspipe` binary).
     - Preserves comments/formatting in JSONC & TOML; only adds/updates the `glasspipe` entry; skips identical existing entries (idempotent no-op, byte-identical on second run); flags user-customized or conflicting entries as `conflict` (even with `--yes`, never overwrites!).
     - Without TTY and without `--yes`, outputs plan without mutating files.
     - Acquires per-user setup lock, checks pre-write file hash/mtime to detect concurrent drift (re-computes at most twice), writes atomically (`0600`/original mode), records receipt in `<stateRoot>/setup/<tx>/receipt.json` (`0600`), and supports `--undo <receipt>` reverting ONLY entries whose current content still matches what setup wrote.
   - Exit codes: `0` ok/noop, `2` usage/args, `3` stopped (`status`), `4` instance/port conflict, `5` invalid directory, `6` setup conflict/partial, `7` startup timeout or protocol incompatibility.

### 7.4 Open AI Client Plugins & IDE Universal Extension (`.vsix`) (`入口生态第二阶段`)

> Frozen single source of truth shared between `scripts/build-plugins.mjs`, `.agents/plugins/`, `.claude-plugin/`, `plugins/`, `web/`, and `extensions/vscode/`.

#### 7.4.1 AI Client Open Plugin Packages (`Codex` / `Claude Code` / `Antigravity`)
1. **Single Source of Truth & Build Script (`scripts/build-plugins.mjs`)**:
   - `skills/glasspipe/SKILL.md` is the ONLY editable workflow skill source.
   - `cli/package.json` `version` (currently `1.3.0`) is the ONLY version source across all plugin manifests and marketplace entries.
   - `web/public/pipeline.svg` is the icon source for plugin assets (`plugins/antigravity/glasspipe/assets/logo.svg`).
   - `scripts/build-plugins.mjs` deterministically builds/updates all committed plugin trees and marketplace catalogs (2-space indented JSON with trailing newline). All referenced plugin files MUST exist as real committed files (zero symlinks pointing outside a plugin root, zero gitignored dist-only plugin trees).
   - `node scripts/build-plugins.mjs --check` verifies byte-for-byte parity between generated output and committed files, exact `skills/glasspipe/SKILL.md` SHA-256 parity, exact `cli/package.json` version parity, zero symlinks, and zero stray untracked files inside `plugins/{codex,claude,antigravity}/glasspipe/`.
   - **No hooks / no auto-download in V1.3**: plugins strictly invoke the user's installed `glasspipe mcp` over stdio; they never auto-download binaries, never install lifecycle hooks, and never write files into observed repositories.

2. **Exact Plugin & Marketplace Output Contract**:
   - **Codex (`.agents/plugins/marketplace.json` + `plugins/codex/glasspipe/`)**:
     - `.agents/plugins/marketplace.json`:
       ```json
       {
         "name": "glasspipe-tools",
         "plugins": [
           {
             "name": "glasspipe",
             "source": { "source": "local", "path": "./plugins/codex/glasspipe" },
             "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
             "category": "Productivity"
           }
         ]
       }
       ```
     - `plugins/codex/glasspipe/plugin.json`: `$schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`, `name: "glasspipe"`, `version` (from `cli/package.json`), `description`.
     - `plugins/codex/glasspipe/mcp.json`: `$schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`, `mcpServers.glasspipe: { type: "stdio", command: "glasspipe", args: ["mcp"] }`.
     - `plugins/codex/glasspipe/skills/glasspipe/SKILL.md`: exact copy of `skills/glasspipe/SKILL.md`.
   - **Claude Code (`.claude-plugin/marketplace.json` + `plugins/claude/glasspipe/`)**:
     - `.claude-plugin/marketplace.json`: `name: "glasspipe-tools"`, `owner: { name: "Glasspipe" }`, `metadata: { description }`, `plugins: [{ name: "glasspipe", source: "./plugins/claude/glasspipe", description, version, author: { name: "Glasspipe" }, repository: "https://github.com/DilzatAzat/glasspipe", license: "MIT" }]`.
     - `plugins/claude/glasspipe/.claude-plugin/plugin.json`: `name: "glasspipe"`, `version`, `description`, `author: { name: "Glasspipe" }`, `repository: "https://github.com/DilzatAzat/glasspipe"`, `license: "MIT"`.
     - `plugins/claude/glasspipe/.claude-plugin/icon.svg`: exact copy of `web/public/pipeline.svg` (eliminates local `ICON_MISSING` warning under `--strict --profile directory`; public directory submission requires a 512–2048px PNG/JPEG).
     - `plugins/claude/glasspipe/.mcp.json` (at plugin root — auto-discovered, NEVER inside `.claude-plugin/` and NEVER duplicated in `plugin.json`): `{ "mcpServers": { "glasspipe": { "command": "glasspipe", "args": ["mcp"] } } }`.
     - `plugins/claude/glasspipe/skills/glasspipe/SKILL.md`: exact copy of `skills/glasspipe/SKILL.md`.
     - `plugins/claude/glasspipe/README.md`: concise (>=40 words) English/bilingual install & usage overview referencing `npm install -g glasspipe`, `claude plugin marketplace add ./`, and `glasspipe setup` (satisfies Claude plugin directory README check).
   - **Antigravity (`plugins/antigravity/glasspipe/`)**:
     - `plugins/antigravity/glasspipe/plugin.json`: `name: "glasspipe"`, `displayName: "Glasspipe"`, `version`, `description`, `author: { name: "Glasspipe" }`, `repository: "https://github.com/DilzatAzat/glasspipe"`, `logo: "assets/logo.svg"`.
     - `plugins/antigravity/glasspipe/mcp_config.json`: `{ "mcpServers": { "glasspipe": { "command": "glasspipe", "args": ["mcp"] } } }`.
     - `plugins/antigravity/glasspipe/assets/logo.svg`: exact copy of `web/public/pipeline.svg`.
     - `plugins/antigravity/glasspipe/skills/glasspipe/SKILL.md`: exact copy of `skills/glasspipe/SKILL.md`.

3. **Official Validator & Automated Acceptance (`scripts/test-plugins.mjs`, `npm run test:plugins`)**:
   - Runs `node scripts/build-plugins.mjs --check`, schema/structure/symlink/SHA-256 assertions for all 3 targets.
   - Runs official local CLIs against disposable temp homes (never mutating user `~/.codex`, `~/.claude`, or `~/.gemini`):
     - `claude plugin validate --strict <repo>` and `claude plugin validate --strict <repo>/plugins/claude/glasspipe`.
     - `CODEX_HOME=<tmp> codex plugin marketplace add <repo> --json` → `codex plugin list --available --json` → `codex plugin add glasspipe@glasspipe-tools --json` (asserts cached plugin files match).
     - `PATH=<tmp-with-glasspipe-bin>:$PATH agy plugin validate --strict <repo>/plugins/antigravity/glasspipe`.

#### 7.4.2 IDE Universal Extension (`.vsix` · VS Code / Cursor) & Web Host Bridge
1. **Web Host Bridge (`web/src/transport.ts` & Read-Only Sidebar Mode)**:
   - `Transport` exposes `readonly capabilities: HostCapabilities`:
     ```ts
     export interface HostCapabilities {
       readonly mode: 'browser' | 'ide'
       readonly readonly: boolean
       readonly canSwitchProject: boolean
       readonly canOpenSource: boolean
       readonly canOpenInBrowser: boolean
     }
     ```
     and optional methods `openSource?(path: string, line?: number): void`, `openInBrowser?(): void`, `selectFolder?(): void`, `refreshHost?(): void`, `subscribeHostState?(cb: (state: IdeHostState) => void): () => void`.
   - `browserTransport` sets `{ mode: 'browser', readonly: false, canSwitchProject: true, canOpenSource: false, canOpenInBrowser: false }`, preserving 100% of existing browser behavior.
   - `defaultTransport`: when `window.__GLASSPIPE_HOST__?.mode === 'vscode'` and `typeof window.acquireVsCodeApi === 'function'`, activates `vscodeTransport` (`{ mode: 'ide', readonly: true, canSwitchProject: false, canOpenSource: true, canOpenInBrowser: true }`). Never uses `fetch`, `WebSocket`, `history.pushState`, or `history.replaceState` in IDE mode.
   - **Strict Webview ↔ Extension Message Protocol**:
     - **Webview → Host (strictly whitelisted)**:
       - `{ type: 'ready' }`
       - `{ type: 'read', id: string, generation: number, op: HostReadOp, args?: Record<string, string | number> }` where `HostReadOp` is strictly `'boards' | 'file' | 'diff' | 'search' | 'activity' | 'requests' | 'runs' | 'run'` (read-only GET proxy only; no `project_id` accepted from webview — host always injects its bound `project_id`).
       - `{ type: 'subscribe', generation: number }` / `{ type: 'unsubscribe', generation: number }`
       - `{ type: 'openSource', path: string, line?: number }`
       - `{ type: 'openInBrowser' }` (no URL parameter allowed; host opens its own verified loopback URL)
       - `{ type: 'selectFolder' }` / `{ type: 'refresh' }`
     - **Host → Webview**:
       - `{ type: 'state', generation: number, status: 'ready', project_id: string, project_name: string, folder_name: string }`
       - `{ type: 'state', generation: number, status: 'loading' | 'empty' | 'ambiguous' | 'untrusted' | 'unsupported' | 'error', message: string, canSelectFolder?: boolean, canRetry?: boolean }`
       - `{ type: 'reply', id: string, generation: number, project_id?: string, ok: true, data: unknown }` | `{ type: 'reply', id: string, generation: number, project_id?: string, ok: false, status: number, error: ApiErrorBody }`
       - `{ type: 'event', generation: number, project_id: string, event: BoardMessage }`
       - `{ type: 'disconnected', generation: number, project_id: string }`
   - **IDE Sidebar UI Rules (`web/src/`)**:
     - Hide global project switcher (`BoardHeader`) and unavailable write/mutation controls (`提要求`, review confirmation `确认通过`/`还要再改`, `干涉此模块`/`请 AI 修复`/`提后续要求`, `重新扫描代码线索`, `删除工作记录`).
     - Expose **`在浏览器打开`** action in `BoardHeader` and `NodeInspector` footer (`"在浏览器中提要求或验收改动"`) calling `transport.openInBrowser?.()`.
     - Expose **`在编辑器打开`** button in `CodePreview.tsx` (passing `path` and resolved 1-based `focus ?? line`) calling `transport.openSource?.(path, focus ?? line)`.
     - Preserve ZERO occurrences of the 7 banned internal jargon terms across `web/src`, `web/dist`, `cli/dist/web`, and `extensions/vscode/media/web`.

2. **Extension Manifest, Trust Boundary & Multi-Root Behavior (`extensions/vscode/`)**:
   - `extensions/vscode/package.json`: `name: "glasspipe"`, `displayName: "Glasspipe"`, `publisher: "glasspipe"`, `version` synced with `cli/package.json` (`1.3.0`), `engines.vscode: "^1.85.0"` (VS Code & Cursor compatible), `main: "./dist/extension.cjs"`, `capabilities.untrustedWorkspaces.supported: false`, `capabilities.virtualWorkspaces.supported: false`.
   - Commands: `glasspipe.open` (`在浏览器中打开项目地图`), `glasspipe.refresh` (`刷新项目地图`), `glasspipe.selectFolder` (`选择工作区文件夹`).
   - Activity Bar view container `glasspipe` (`media/activitybar.svg`) + WebviewView `glasspipe.map` (`项目地图`), activation on `onView:glasspipe.map` and commands.
   - Optional settings: `glasspipe.cliPath` (explicit absolute CLI executable override), `glasspipe.port` (optional daemon port override).
   - **Trust & Remote Boundary (`src/workspace.ts`, `src/cli.ts`)**:
     - Untrusted workspace (`!vscode.workspace.isTrusted`) → refuse CLI execution and display untrusted notice.
     - Remote / virtual workspace (`vscode.env.remoteName` set or folder `uri.scheme !== 'file'`) → refuse CLI execution and display unsupported notice (never pass remote paths to local CLI or connect to wrong localhost).
     - No open folders → show idle/empty state, never launch CLI.
     - Single `file:` folder → auto-follow; multi-root → respect explicit pinned folder (`glasspipe.selectFolder`), else follow `activeTextEditor` folder, else show QuickPick / `ambiguous` prompt to select folder.
     - Invokes verified absolute CLI via `execFile(cliPath, ['--json', '--no-open', ...(port ? ['--port', String(port)] : []), '--', folderFsPath], { shell: false })` — NEVER invokes workspace-local scripts or `shell: true`. Validates returned `project_id`, `project_dir === realpathSync(folderFsPath)`, and exact loopback `url === http://127.0.0.1:<port>/?project=<encoded>`.
     - Per-window independent state; switching folder or closing view/window disposes ONLY that window's bridge subscriptions and pending requests, NEVER stops the shared `glasspipe` daemon.
   - **Sidebar CSP & Path Guard (`src/Sidebar.ts`, `src/bridge.ts`, `src/pathGuard.ts`)**:
     - Bundles `web/dist` into `extensions/vscode/media/web/` during `npm run build:vscode`; `localResourceRoots` restricted to `[media/web]`; nonce CSP with `connect-src 'none'` and `frame-ancestors 'none'`; rewrites `/assets/...` and `/pipeline.svg` via `webview.asWebviewUri`.
     - `bridge.ts` enforces the exact message whitelist above, injects bound `project_id`, checks `generation`, proxies read-only GET requests over loopback HTTP and WS events over loopback `ws://127.0.0.1:<port>/ws?project_id=<bound>` (no wildcard CORS needed).
     - `pathGuard.ts` independently validates `openSource(path, line)` before `showTextDocument`: rejects null bytes, absolute/`~`/drive paths, `..`, `.git`, `node_modules`, `.env*`, secret filenames/extensions (`.pem`, `.key`, `.p12`, `id_rsa`, `.npmrc`, `credentials.json`, etc.), verifies canonical `realpath` stays strictly inside bound folder `realpath` (no symlink escape), converts 1-based `line` to clamped 0-based `Position`.
   - **Packaging & Testing (`npm run build:vscode`, `npm run package:vscode`, `npm run test:vscode`)**:
     - `esbuild` bundles `src/extension.ts` → `dist/extension.cjs` (`cjs`, `node`, `external: ['vscode']`), copies `web/dist` (excluding `.map` & dotfiles) to `media/web/`.
     - `@vscode/vsce` produces `extensions/vscode/glasspipe-<version>.vsix` via `vsce package --no-dependencies`.
     - `npm run test:vscode` runs automated tests covering `pathGuard`, `bridge` (whitelist, bound `project_id`, generation isolation, dispose without stopping daemon), multi-root/trust/remote selection, and `.vsix` archive verification.

---

## 8. V1.4 Step 1 — Embedded Terminal TUI (`glasspipe tui` · Ghostty / tmux Native Pane)

> Frozen contract for `cli/src/tui/**`, `cli/src/cli.ts`, and `scripts/test-tui.mjs`. Zero new runtime npm dependencies (reuses `ws` already bundled in `cli/package.json`).

### 8.1 CLI Command Surface
- `glasspipe tui [dir] [--port N] [--view work|journey|arch] [--once] [--width N] [--height N]`
  - Defaults `dir` to `process.cwd()`; supports `--` separator, spaces, and non-ASCII paths; validates canonical directory (`realpathSync`, exit `5` on invalid dir).
  - Calls `ensureDaemon(port)` and `resolveProject(live, dir)` — NEVER starts a second server, NEVER writes to the observed repo, and NEVER stops the shared daemon on quit (`q` / `Ctrl-C`).
  - Existing `glasspipe [dir]` browser behavior and `--no-open --json` remain 100% unchanged for V1.3 compatibility.
  - `--view work|journey|arch`: overrides initial tab. When omitted, defaults to `work` if the project has at least one `HarnessRun`, otherwise `journey` (or `arch` if only architecture board exists).
  - `--once` (single-frame snapshot mode): fetches initial snapshot, renders one static clean frame at `--width` (default `process.stdout.columns || 100`) × `--height` (default `process.stdout.rows || 30`) to `stdout`, closes cleanly, and exits `0` without enabling TTY raw mode or alternate screen.
  - Interactive mode (without `--once`): requires TTY `stdin` & `stdout` (if non-TTY, prints clear error to `stderr` advising `--once` and exits `2`). Enters alternate screen (`\x1b[?1049h`), hides cursor (`\x1b[?25l`), enables raw mode, listens to `SIGWINCH`, and ALWAYS restores cursor, normal screen (`\x1b[?25h\x1b[?1049l`), and cooked mode in `finally` / `SIGINT` / `SIGTERM` / error paths.

### 8.2 Loopback Live Client (`cli/src/tui/client.ts`)
- Connects strictly to `http://127.0.0.1:<port>` (no `Origin` header, `Host: 127.0.0.1:<port>`) and `ws://127.0.0.1:<port>/ws?project_id=<encoded>` bound to the resolved `project_id`.
- Enforces `(instance_id, stream_id, seq)` monotonicity: ignores `seq <= seen`, triggers full `GET /api/boards?project_id=<id>` re-hydrate on `seq` gap, handles heartbeat `ping`/`pong` (15s interval, 8s deadline) and initial snapshot timeout (10s), reconnects with bounded backoff on disconnect/daemon restart, and drops stale responses.
- Supports full in-terminal operations scoped to bound `project_id`:
  - Read: `GET /api/boards`, `GET /api/file`, `GET /api/diff`, `GET /api/search`
  - Mutate (blocked cleanly on `is_demo` with notice): `POST /api/requests`, `PATCH /api/requests/:id` (with `expected_revision`), `POST /api/projects/rescan`.

### 8.3 Views, Responsive Layout & Keyboard Interaction (`cli/src/tui/{width,model,state,input,render}.ts`)
1. **Accurate East Asian / CJK Cell Width (`width.ts`)**:
   - Computes real terminal display width (East Asian Wide/Fullwidth & emoji = 2 cells, combining marks & ANSI CSI escapes = 0 cells); provides `stripAnsi`, `displayWidth`, `truncateWidth(text, maxCols)`, and `wrapWidth(text, maxCols)`.
   - Guarantee: every rendered row's visible width is strictly `<= cols` so borders and alignment NEVER break in Ghostty or tmux at narrow (`48–95` cols) or wide (`>=96` cols) pane sizes.
2. **Three First-Class Tabs (`1` / `2` / `3` or `Tab`)**:
   - **`工作白盒` (`work`)**: Active & recent runs list (auto-captured Claude Code / Codex sessions + API/MCP runs), horizontal/compact macro phase track (`① 调研 → ② 改造 → ③ 验证`) with status glyphs, conclusion headline (`macro_summary`), and **涉及模块** list (`Enter` jumps to module in map; `e` toggles collapsed raw `RunSpan[]` — collapsed by default).
   - **`用户全流程` (`journey`)**: Tree view of `journey` root + drillable `child_board_id` subtrees with breadcrumbs, state-machine badges (`↺ 回到<目标>`, `⟳ 原地生效`, `静默忽略`), blueprint `规划中`, and live review/edit badges.
   - **`系统架构` (`arch`)**: Modules grouped left-to-right by architectural layer with outgoing call/deploy edges and drillable `child_board_id`.
3. **In-Terminal Detail, Code, Diff & Request Loop (Zero Browser)**:
   - Wide pane (`width >= 96`): 2-column split (left pipeline/tree, right live Detail/Trace/Code/Diff). Narrow tmux pane (`width < 96`): single-column primary list + full-pane overlay for Detail/Code/Diff/Search/Compose (`Esc` closes overlay first, then backs up drill stack).
   - Keys: `j/k` or `↑/↓` navigate; `Enter`/`l`/`→` expand or drill/inspect; `h`/`←` collapse or back; `d` detail & 「黑盒透视」 trace; `v` read-only source preview (`GET /api/file` with focus line marker `>`); `g` unified `git diff` viewer (`GET /api/diff`, green `+` / red `-`); `a` approve (`state: 'done'`) / `x` reopen (`state: 'open'`) on `review` requests; `r` inline request composer (supports UTF-8/Chinese IME input, scope toggle for multi-error nodes, `Enter` submit `POST /api/requests`, `Esc` cancel); `/` search overlay (`GET /api/search`); `R` rescan; `?` help; `q` / `Ctrl-C` quit.
   - **Zero 7 banned jargon terms** (`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`) anywhere in `cli/src/tui/` chrome/labels (project source code, `git diff`, error literals, and run spans MUST render verbatim so engineers review real repository content).
4. **Automated Verification (`scripts/test-tui.mjs`, `npm run test:tui`)**:
   - Unit tests for `width.ts` (CJK/emoji/ANSI/wrap/truncate), `input.ts` (arrows/Esc/Ctrl-C/UTF-8 Chinese IME), `state.ts` & `render.ts` (narrow `56x24` & wide `128x36` width-bound invariants, all 3 tabs, overlays, demo read-only, 0 banned words).
   - Integration tests against a real isolated Glasspipe daemon (boards, file, diff, search, createRequest, approve/reopen + revision conflict, rescan, WS live update & seq gap recovery, quit leaves daemon alive & observed repo untouched) + black-box `glasspipe tui <repo> --once` CLI run.

### 8.4 V1.4.1 — 2D Spatial Box-and-Arrow Canvas, Layout A Wide Strip & SGR Mouse (`cli/src/tui/`)
> Target primary viewport: **tmux Layout A** (bottom horizontal strip, ~70% width × ~32% height, e.g. `120–180 cols × 16–22 rows` in Ghostty/tmux), while gracefully adapting to compact (`80–119 × 14–20`) and narrow (`48–79`) panes. Shared contract types live in `cli/src/tui/canvasTypes.ts`.

1. **Full-Width Spatial 2D Canvas (`canvas.ts` & `layout.ts`)**:
   - **No permanent right-half detail split**: the 2D diagram occupies **100% of terminal width** (`rows 3 .. H-2`). Compact **1-line top bar** merges brand + live status + clickable tabs (`1 工作白盒` / `2 用户全流程` / `3 系统架构`), and **1-line bottom summary/shortcut bar** displays the selected card's 1-line summary + key hints. Detail / Trace / Source / Diff / Compose / Search / Help open as clean centered bordered modal overlays (`Esc` or clicking outside dismisses instantly).
   - **2D CellBuffer (`canvas.ts`)**: CJK-aware 2D character/style grid guaranteeing wide glyphs never bisect box borders and every clipped viewport line has visible `displayWidth <= width`.
   - **Architecture 2D Canvas (`buildArchScene`)**:
     - Groups modules left-to-right into columns by architectural `layer` (with topological rank fallback), rendering each module as a crisp 3-row (or 4-row when tall enough) rounded box card (`╭───╮` / `╰───╯`; bold `┏━━━┓` in cyan/blue for selected; dashed `┌┄┄┄┐` in amber for `planned`; magenta badge `●待审`/`⚡AI` for pending review/live edits; blue `+N` pill for drillable `child_board_id`).
     - Routes orthogonal Unicode connectors (`─ │ ╭ ╮ ╰ ╯ ├ ┤ ▶`, dashed `┄ ┆ ▶` for `deploy`/`guard`) with concise verb labels on horizontal gaps; **incoming and outgoing edges of the selected card highlight brightly** while unrelated edges stay dim.
     - Populates accurate spatial `neighbors` (`left`/`right`/`up`/`down`) on every `CanvasCard` (preferring connected targets/sources when moving `→`/`←`).
   - **Journey 2D Branch Tree (`buildJourneyScene`)**:
     - Renders left-to-right tree cards connected by a shared orthogonal trunk (`─┬─▶`, `├─▶`, `└─▶`) with dashed guard elbows (`╰┄┄▶`) below; semantic card markers (`✓` outcome green, `!` error red, `◇ +N` branch amber, `↺` return, `⟳` inline, `◌` silent); gracefully stacks vertically when `viewportWidth < 64`.
   - **Work White-Box Horizontal Pipeline (`buildWorkScene`)**:
     - Designed for Layout A's horizontal strip: top run selector pills → horizontal boxed macro phase track (`╭─① 调研 ✓─╮──▶╭─② 改造 ●─╮──▶╭─③ 验证 ·─╮`) → conclusion headline (`macro_summary`) + clickable touched module pills (clicking or pressing `Enter` jumps directly onto that module card on the 2D map; `e` toggles raw `RunSpan[]`).
2. **SGR Mouse & Spatial Navigation (`input.ts`, `state.ts`, `render.ts`, `index.ts`)**:
   - Interactive mode enables SGR mouse (`\x1b[?1000h\x1b[?1006h`) and ALWAYS disables it (`\x1b[?1006l\x1b[?1000l`) on every exit/signal/crash path.
   - `input.ts` parses SGR mouse press/wheel (`\x1b[<btn;col;rowM`) into `{ kind: 'mouse', action: 'click' | 'wheelUp' | 'wheelDown', col, row }` (1-based terminal coords converted cleanly to 0-based) while still ignoring mouse release (`m`), drag/move, OSC/DCS, unknown CSI, and Alt/Meta chords!
   - Clicking top tabs switches views; single-clicking a card selects it (updating bottom summary & active edge highlights); clicking an already-selected card (or double-click within 450ms) drills into `child_board_id` or opens Detail modal; clicking a work module jumps straight onto its 2D map card; wheel scrolls canvas or active modal; clicking outside a modal closes it.
   - Spatial keyboard navigation: `←`/`→`/`↑`/`↓` (and `h`/`j`/`k`/`l`) move spatially across 2D cards via `neighborOf()`, auto-panning the camera via `focusScroll()` (`H`/`J`/`K`/`L` manual pan); `Enter` drills into `child_board_id` or opens Detail modal; `d`/`v`/`g`/`r`/`a`/`x`/`/`/`R`/`?`/`q` keep full V1.4 functionality with verbatim project source/diff preservation and 0 banned terms in TUI chrome.


---

## 9. V1.4 Step 2 — Zero-Browser IDE Sidebar Full Read-Write Loop (`extensions/vscode/` & `web/`)

> Extends §7.4.2 so VS Code / Cursor engineers can inspect, jump to source, submit requests (`提要求` / `干涉此模块`), review & approve/reopen `git diff`, rescan, and delete non-session runs **entirely inside the IDE sidebar** without opening an external browser window.

1. **Extended Strict Webview ↔ Host Bridge Protocol (`web/src/transport.ts` & `extensions/vscode/src/bridge.ts`)**:
   - Add whitelisted `mutate` message from webview to host:
     `{ type: 'mutate', id: string, generation: number, op: HostMutateOp, args?: Record<string, string>, body?: Record<string, unknown> }`
     where `HostMutateOp` is strictly one of:
     - `'createRequest'` → `POST /api/requests?project_id=<bound>` (JSON body: `board_id`, `node_id`, `error_case_index?`, `scope_label`, `target_message?`, `instruction`)
     - `'updateRequest'` → `PATCH /api/requests/:request_id?project_id=<bound>` (`args.request_id`, JSON body: `state?`, `instruction?`, `expected_revision?`)
     - `'deleteRequest'` → `DELETE /api/requests/:request_id?project_id=<bound>` (`args.request_id`)
     - `'rescan'` → `POST /api/projects/rescan?project_id=<bound>`
     - `'deleteRun'` → `DELETE /api/runs/:run_id?project_id=<bound>` (`args.run_id`)
   - Host `bridge.ts` strictly enforces:
     - Only the 5 whitelisted `HostMutateOp` values above are accepted; unknown ops, arbitrary URLs, extra top-level fields, `project_id` in `args` or `body`, or oversized bodies (> 64 KB) are rejected with `400 INVALID_INPUT` and zero daemon requests.
     - Host ALWAYS injects its bound `project_id` on loopback HTTP (`127.0.0.1:<port>`, no `Origin` header, `Content-Type: application/json` when body is sent).
     - `generation` is verified before dispatch and before posting reply; stale replies are dropped; `retryable` is strictly `false` on mutation network errors (never auto-retry uncertain writes).
     - Response `project_id` MUST equal bound `project_id` (else `409 PROJECT_MISMATCH`).
   - Host `state` (`status: 'ready'`) additionally includes verified loopback `origin: "http://127.0.0.1:<port>"` so copyable MCP/HTTP snippets in `Welcome`, `HarnessView`, and `IntentComposer` display the real local loopback origin instead of `vscode-webview://`.
2. **IDE Sidebar Full-Loop Capabilities (`web/src/`)**:
   - `vscodeTransport` updates capabilities to `{ mode: 'ide', readonly: false, canSwitchProject: false, canOpenSource: true, canOpenInBrowser: true }`.
   - `BoardHeader`, `NodeInspector`, `ModuleList`, `WorkSummary`, `Welcome`, `HarnessView`:
     - Restore full interactive controls inside IDE sidebar: `提要求`, `审改动` (`确认通过` / `还要再改`), `干涉此模块` / `请 AI 修复` / `提后续要求`, `重新扫描代码线索`, `删除工作记录`, and `IntentComposer`!
     - Keep global project switching disabled (`canSwitchProject: false`, folder selection stays controlled by the IDE workspace/command) and keep `在浏览器打开` as a quiet optional action in the top bar / more menu (no longer forcing users out to a browser for writes or review).
     - Keep `在编辑器打开` in `CodePreview.tsx`, `demo` read-only protection, Chromium 114 (`AbortSignal.any`) compatibility, 310px narrow layout integrity, and 0 banned jargon terms!
3. **Verification (`npm run test:vscode`)**:
   - Extend `bridge.test.mjs`, `webTransport.test.mjs`, `hostPage.test.mjs`, and `vsix.test.mjs` to test all 5 whitelisted mutations (injecting bound `project_id`, rejecting foreign `project_id`/non-whitelisted mutations/oversized bodies, non-retryable network errors, generation isolation, copyable snippet origin without `vscode-webview://`, and full fresh `.vsix` repackaging).

---

## 10. V1.4 Step 3 — AI Client Native Embedding (MCP Apps · `ui://`)

> Frozen single source of truth shared between `server/`, `cli/`, `web/`, `scripts/`, and `skills/glasspipe/`.
> Implements the official **MCP Apps extension specification** (`io.modelcontextprotocol/ui`, protocol version `2026-01-26`, MIME type `text/html;profile=mcp-app`) with zero new runtime npm dependencies and zero external network calls from the sandboxed iframe.

### 10.1 MCP Resource & Tool Surface (`server/src/mcpApp.ts`, `server/src/tools.ts`, `server/src/server.ts`)
1. **UI Resource (`ui://glasspipe/viewer`)**:
   - Registered via `server.registerResource('glasspipe-viewer', 'ui://glasspipe/viewer', ...)` with:
     - `mimeType: 'text/html;profile=mcp-app'`
     - `_meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } }` (repeated on `contents[0]._meta` in `resources/read` response).
   - Serves a single self-contained HTML document (`mcp-app/viewer.html`, built by `scripts/build-mcp-app.mjs` from `web/dist` with CSS, JS module, and SVG logo data URI inlined — zero `<link rel="stylesheet">`, zero external `<script src>`, zero external URLs).
   - Resolved relative to `import.meta.url` (or explicit `webRoot` sibling `mcp-app/viewer.html`), NEVER `process.cwd()`. When the built file is absent (e.g., dev unit tests), returns a valid minimal `text/html;profile=mcp-app` fallback document cleanly instead of crashing.
2. **Model-Facing Interactive Tool (`show_glasspipe`)**:
   - Registered via `server.registerTool('show_glasspipe', ...)` with:
     - `_meta: { ui: { resourceUri: 'ui://glasspipe/viewer', visibility: ['model', 'app'] }, 'ui/resourceUri': 'ui://glasspipe/viewer' }` (dual nested + flat key for broad MCP Apps host compatibility).
     - `inputSchema`: `{ project_id?: string, project_dir?: string, view?: 'journey' | 'architecture' | 'runs', board_id?: string, node_id?: string }`.
   - Enforces the exact same daemon project isolation as `resolve_project` / `get_cold_start_context` (respects `pinnedProjectId`, never guesses another project, never writes `.pipeline/` into target repos).
   - **Zero LLM Context Bloat + Instant Hydration**:
     - `content[0].text`: compact human-readable summary (project name, board titles, pending review count, active run count, verified loopback `url`) so text-only clients degrade gracefully.
     - `structuredContent`: compact `{ project_id, project_name, view, board_id, node_id, url, is_demo, board_count, run_count, review_count }` (omits bulky board graphs).
     - `_meta: { glasspipe: { project_id, project_name, view, board_id, node_id, url, snapshot } }`: carries the full initial `SnapshotPayload` for instant zero-round-trip iframe hydration (hidden from LLM context; guest falls back to `glasspipe_app_read` `op: 'boards'` if a host strips `_meta`).
3. **App-Only Bridge Tools (`visibility: ['app']`)**:
   - Hidden from LLM tool selection via `_meta: { ui: { visibility: ['app'] } }` while callable by the embedded Glasspipe iframe over the same MCP session:
   - **`glasspipe_app_read`** (`annotations: { readOnlyHint: true }`):
     - Input: `{ project_id: string, op: 'boards' | 'file' | 'diff' | 'search' | 'activity' | 'requests' | 'runs' | 'run', args?: Record<string, string | number> }`.
     - Executes the exact same sandboxed, project-scoped read logic as §7.2 / §9 (`ProjectFiles` sandbox rejecting `..`, escaping symlinks, `.env*`, `.pem`, `.key` with `403 ACCESS_DENIED`).
     - Returns `structuredContent: { ok: true, project_id, data }` AND `content: [{ type: 'text', text: JSON.stringify({ ok: true, project_id, data }) }]`. On error, returns `isError: true` + `structuredContent: { ok: false, status, error: { error, code, project_id, retryable } }` (and mirrored JSON text).
   - **`glasspipe_app_mutate`** (`annotations: { readOnlyHint: false }`):
     - Input: `{ project_id: string, op: 'createRequest' | 'updateRequest' | 'deleteRequest' | 'rescan' | 'deleteRun', args?: Record<string, string>, body?: Record<string, unknown> }`.
     - Enforces exact §9 rules: strictly 5 whitelisted ops, rejects `project_id` inside `args`/`body`, rejects serialized `body` > 64 KB with `400 INVALID_INPUT`, enforces `demo` read-only (`403 DEMO_READ_ONLY`), pins `expected_revision` (`409`), and broadcasts live WS updates so browser/IDE/TUI tabs stay synchronized.
     - Returns the same `{ ok: true, project_id, data }` / `{ ok: false, status, error }` envelope.

### 10.2 Stdio Proxy Forwarding (`cli/src/mcpProxy.ts`)
- Advertises `capabilities: { tools: {}, prompts: {}, resources: {} }` on the stdio `Server`.
- Forwards `ListResourcesRequestSchema`, `ReadResourceRequestSchema`, and `ListResourceTemplatesRequestSchema` to the upstream HTTP daemon (safe read-only retry on daemon restart, matching `tools/list`).
- Preserves client `capabilities` (specifically `extensions`, including `io.modelcontextprotocol/ui`) when opening the upstream `Client` session so the daemon can inspect UI extension support.
- `glasspipe_app_mutate` (`readOnlyHint: false`) is NEVER silently retried on lost session.

### 10.3 Guest MCP App Bridge & UI Integration (`web/src/mcpApp.ts`, `web/src/transport.ts`, `web/src/App.tsx`, `web/src/NodeInspector.tsx`)
1. **JSON-RPC `postMessage` Guest Protocol (`web/src/mcpApp.ts`)**:
   - Zero external runtime dependencies; speaks JSON-RPC 2.0 to `window.parent` strictly verifying `event.source === parent` on every incoming message.
   - **Handshake**:
     1. Sends request `ui/initialize` (`{ protocolVersion: '2026-01-26', appInfo: { name: 'glasspipe', version: '1.3.0' }, appCapabilities: {} }`).
     2. Applies returned `hostContext` (`theme: 'light' | 'dark'`, `styles.variables` CSS custom properties) and immediately sends notification `ui/notifications/initialized`.
   - **Host → Guest Notifications**:
     - `ui/notifications/tool-input`: records requested `{ project_id, view, board_id, node_id }`.
     - `ui/notifications/tool-result`: extracts `{ project_id, project_name, view, board_id, node_id, url }` + optional initial `_meta.glasspipe.snapshot`, transitions host state to `'ready'`, and serves the initial snapshot on the first `GET /api/boards` without an extra round-trip (falling back to `tools/call` `glasspipe_app_read` if snapshot was stripped).
     - `ui/notifications/host-context-changed`: updates light/dark theme & host CSS variables live.
     - `ui/resource-teardown`: stops polling timers, removes listeners, cancels pending calls cleanly.
   - **Guest → Host Requests & Notifications**:
     - `tools/call` → `glasspipe_app_read` / `glasspipe_app_mutate` (reusing `hostRead()` / `hostMutate()` strict whitelists; unwraps `structuredContent` with `content[0].text` JSON fallback; never retries mutations on error).
     - `ui/open-link` (`{ url }`): validates `loopbackOrigin(url)` before requesting the host to open the local Glasspipe tab.
     - `ui/message` (`{ role: 'user', content: [{ type: 'text', text }] }`): sends a follow-up instruction into the host chat when the user clicks **"发回对话"**.
     - `ui/notifications/size-changed` (`{ width, height }`): debounced `ResizeObserver` height notification clamped to `[360, 900]` px.
   - **Adaptive Live Sync**: `subscribe()` polls `glasspipe_app_read` (`op: 'boards'`) every `5000ms` while `document.visibilityState !== 'hidden'` (paused when hidden), emitting `snapshot` only when `(instance_id, stream_id, seq)` advances, plus triggering an immediate refresh after any successful `glasspipe_app_mutate`.
2. **Embedded Host Compatibility (`web/src/transport.ts`, `App.tsx`, `NodeInspector.tsx`)**:
   - `HostCapabilities['mode']` becomes `'browser' | 'ide' | 'mcp-app'` with optional `readonly canSendMessage?: boolean`.
   - `detectTransport()` activates `createMcpAppTransport()` when `window.__GLASSPIPE_HOST__?.mode === 'mcp-app'`.
   - `mcp-app` mode NEVER calls `fetch`, `WebSocket`, `history.pushState`, or `history.replaceState` (safe inside `origin: "null"` / `srcdoc` sandboxed iframes).
   - `App.tsx` honors initial `{ view, board_id, node_id }` delivered via `IdeHostState` (`status: 'ready'`), applies `data-theme="dark" | "light"` from `hostContext`, and `NodeInspector.tsx` renders a quiet **"发回对话"** action when `canSendMessage` is true.
   - Zero occurrences of the 7 banned internal jargon terms across `web/`, `server/`, `cli/`, and built `mcp-app/viewer.html`.

### 10.4 Packaging & Automated Acceptance (`scripts/build-mcp-app.mjs`, `scripts/build-release.mjs`, `npm run test:mcp-app`)
- `scripts/build-mcp-app.mjs` bundles `web/dist` into a single self-contained HTML file (`server/dist/mcp-app/viewer.html`, copied to `cli/dist/mcp-app/viewer.html` by `build-release.mjs`), injecting `window.__GLASSPIPE_HOST__ = { mode: 'mcp-app', logo: 'data:image/svg+xml;base64,...' }` and escaping `</style>` / `</script>`.
- `npm run test:mcp-app` runs both `scripts/test-mcp-app-server.mjs` (HTTP + stdio proxy + resource + tools + sandbox + WS sync) and `scripts/test-mcp-app-web.mjs` (guest JSON-RPC handshake + hydration + reads/writes + theme + resize + teardown + 0 banned words).

---

## 11. V1.6 Addendum — Native MCP Real-Time Sync Loop, Drift Visibility & Out-of-the-Box SOP

> Frozen single source of truth shared between `server/`, `cli/`, `web/`, `skills/glasspipe/`, `plugins/`, and `docs/`.
> Connects the user's existing AI client model directly to Glasspipe over MCP with zero extra LLM API keys and zero writes into target repositories: code changes trigger automatic map updates before an AI turn ends, and board feedback (`REQ-xx`) flows directly into the AI's next prompt.

### 11.1 Server Additions (`server/src/store.ts`, `server/src/tools.ts`, `server/src/server.ts`)
1. **Atomic Board Deletion (`store.deleteBoard` + MCP `delete_board`)**:
   - `BoardStore.deleteBoard(boardId)` rejects read-only `demo` (`403 DEMO_READ_ONLY`), rejects unknown `board_id` (`StoreError`), deletes the board, clears any `child_board_id === boardId` links on surviving boards, writes atomically, and increments `revision`.
   - MCP tool `delete_board({ project_id?, board_id })` enforces daemon project isolation (`pinnedProjectId` / explicit `project_id`), deletes the obsolete board (e.g. when a feature/module is retired), refreshes freshness, broadcasts `board_updated`, and returns `{ ok: true, project_id, deleted_board_id, cleared_links, remaining_boards }`.
2. **On-Demand Freshness Refresh (`GET /api/boards?project_id=<id>&refresh=1`)**:
   - When `refresh=1` is passed on `GET /api/boards` (and project is non-demo), server calls `projects.refresh(ctx, true)` before snapshotting so `glasspipe hook` and `glasspipe drift` always read millisecond-accurate `node_freshness`.

### 11.2 Bidirectional Native Client Hooks (`cli/src/hook.ts`)
Command: `glasspipe hook <claude|codex|agy> <stop|prompt>`
- Reads JSON payload from `stdin` (bounded 500ms timeout, 256 KB cap). Always **fail-open** (`{}` + exit `0`) on malformed JSON, timeout, offline daemon, or unmapped directories so hooks NEVER hang or break a client.
- **Zero-overhead unmapped fast path**: resolves workspace dir (`payload.cwd || payload.workspacePaths?.[0] || process.cwd()`), canonicalizes via `realpathSync`, reads `<stateRoot>/projects.json` (matching the longest registered `project_dir` containing `cwd`). If unregistered or `<stateRoot>/projects/<id>/boards.json` has `0` boards → outputs `{}` immediately without starting a daemon.
- **Code → Board (`stop` event)**:
  - **Loop guard**:
    - `claude` / `codex`: if `payload.stop_hook_active === true` → `{}`.
    - `agy`: if `payload.continuationActive === true` OR (`payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL'`) → `{}`.
  - Fetches `GET /api/boards?project_id=<id>&refresh=1` from the running daemon (1.8s timeout). If unreachable → `{}`.
  - Collects `missing` and `stale` nodes from `snapshot.node_freshness` (excluding `planned` and `unverified`). If `0` drifted nodes → records clean state in `<stateRoot>/hook-state/<id>.json` (`0600`) and outputs `{}`.
  - Computes deterministic `driftSig = sha256(head_commit + '|' + sortedDirtyFiles + '|' + sortedMissingKeys + '|' + sortedStaleKeys)`.
  - If `<stateRoot>/hook-state/<id>.json` already recorded `last_drift_sig === driftSig` → outputs `{}` (prevents nagging on repeated pure-Q&A turns when code did not change).
  - Otherwise persists `last_drift_sig` atomically (`0600`) and emits:
    - `claude` / `codex`: `{ "decision": "block", "reason": "<Chinese sync prompt naming project_id, missing/stale counts, top 5 drifted nodes & reasons, directing check_drift -> upsert_nodes / remove_node_ids / delete_board>" }`
    - `agy`: `{ "decision": "continue", "reason": "<same prompt>" }`
- **Board → Code (`prompt` event)**:
  - For `agy`: ONLY triggers when `payload.invocationNum === 0` (or undefined); any `invocationNum > 0` returns `{}` immediately.
  - Reads `<stateRoot>/projects/<id>/requests.json` directly (<2ms, no daemon needed). Filters `state === 'open'`. If empty → `{}`.
  - Computes `reqSig = sha256(open.map(r => `${r.id}:${r.revision}`).sort().join('|'))`.
  - Extracts user prompt text (`payload.prompt || payload.lastUserInput || ''`). Injects when either this session has not seen `reqSig` yet OR the prompt explicitly mentions Glasspipe/board (`glasspipe|地图|画板|看板|架构图|标的那处|REQ-\d+`), then records `prompt_sessions[sessionKey] = reqSig` (LRU capped at 20).
  - Emits up to 5 open requests (`REQ-xx · 模块「<node_title>」（<scope_label>）：<instruction>`) instructing the AI to call `claim_request({ project_id, request_id })` when handling the feedback:
    - `claude` / `codex`: `{ "hookSpecificOutput": { "hookEventName": "UserPromptSubmit", "additionalContext": "..." } }`
    - `agy`: `{ "injectSteps": [{ "systemMessage": { "systemMessage": "..." } }] }`

### 11.3 Upgraded `glasspipe setup` (MCP + Skill + Live-Sync Hooks) & Undo (`cli/src/setup/`)
- `SetupAction['kind']` expands to `'mcp' | 'skill' | 'hooks'`. `glasspipe setup` installs all three by default (`--no-hooks` skips hooks).
- Hook files per client (user-level only, NEVER inside target repos):
  - `claude`: `~/.claude/settings.json` (`hooks.Stop` + `hooks.UserPromptSubmit`, preserving all existing hooks such as Botmux or custom user hooks)
  - `codex`: `${CODEX_HOME:-~/.codex}/hooks.json` (`hooks.Stop` + `hooks.UserPromptSubmit`, preserving existing entries)
  - `agy`: `~/.gemini/config/hooks.json` (named top-level `"glasspipe"` object with `"Stop"` and `"PreInvocation"`, preserving existing `"botmux"` / `"feishu-mirror"` / custom keys)
  - `cursor`: MCP + Skill only (no hooks action).
- Idempotency, conflict protection, and `--undo`:
  - Exact matching Glasspipe hook entries report `noop` with unchanged file bytes/mtimes.
  - A pre-existing Glasspipe hook pointing to a different command reports `conflict` without overwriting.
  - Receipts (`schema: 1`, `0600`) record only hashes and metadata (NEVER user config contents). `--undo` verifies `afterHash` and removes ONLY Glasspipe's injected hook entries (deleting the file if `beforeHash === null`), verifying `inverseHash` against `beforeHash` so non-Glasspipe hooks remain byte-for-byte intact.

### 11.4 Diagnostics CLI (`glasspipe drift` & `glasspipe doctor`)
- `glasspipe drift [dir] [--json] [--port N]`: queries `/api/boards?project_id=<id>&refresh=1` (or inspects local registry if unmapped), reports `{ project_id, head_commit, ok_count, stale_count, missing_count, planned_count, open_requests, missing: [...], stale: [...] }`. Exit codes: `0` clean, `1` drifted, `3` unmapped/stopped.
- `glasspipe doctor [dir] [--json] [--port N]`: reports end-to-end live-sync readiness:
  1. Daemon status (`running/stopped`, port, version, `mcp_sessions`)
  2. Each detected client (`codex`, `claude`, `cursor`, `agy`): `mcp`, `skill`, `hooks` status (`ok` / `missing` / `conflict` / `n/a`)
  3. Current project map status (`registered`, `board_count`, `ok/stale/missing`, `open_requests`)
  4. Actionable 1-line next steps when anything is incomplete.

### 11.5 Cross-Surface Real-Time Drift Visibility (TUI + Web + IDE + MCP App)
- **Zero banned jargon words**: strictly 0 occurrences of `锚点`, `处待核对`, `定位失效`, `扫描发现`, `分支续接`, `任务包`, `存为备忘` across all UI, CLI, and built bundles.
- **TUI (`cli/src/tui/`)**:
  - `node_freshness` carries `reason?: string`.
  - Cards on non-demo projects show `!缺失` (`error` tone + `error` border when unselected) for `state === 'missing'` and `△变动` (`branch` tone) for `state === 'stale'`.
  - Header/context strip shows compact live drift summary (`⚠ M 源码缺失 · S 源码已变`) whenever `missing + stale > 0`.
  - Detail panel shows exact `fresh.reason` and sync hint when a `missing`/`stale` node is selected.
- **Web / IDE Sidebar / MCP App (`web/src/`)**:
  - Cards on non-demo projects show clean drift badge (`源码缺失` in red / `源码已变` in amber, `title={fresh.reason}`) and subtle `data-drift` styling.
  - Top bar / `WorkspaceBar` displays compact drift summary when `missing + stale > 0`, with 1-click copy sync prompt (`用 Glasspipe check_drift 并把看板同步到最新源码`) and jump to first drifted node.
  - `NodeInspector` shows the exact `fresh.reason` cleanly for `missing` and `stale` nodes.

### 11.6 Standardized GitHub SOP & Plugin Sync
- `skills/glasspipe/SKILL.md` updated for `delete_board`, automatic `Stop` hook drift sync, `prompt` hook request pickup, and `glasspipe doctor`; `npm run build:plugins` updates all 3 plugin bundles.
- New bilingual guide `docs/guides/live-sync.md` & `docs/guides/zh/live-sync.md`, linked from `README.md`, `README_zh.md`, `docs/i18n/README.{zh-TW,ja,ko,es}.md`, and existing guides (`ai-clients`, `workflows`, `terminal-tui`).
- Out-of-the-box 3-step SOP at the top of every README: `Install CLI` → `glasspipe setup` (MCP + Skill + Live-Sync Hooks) & restart AI client → `glasspipe doctor` + `glasspipe tui` (live bidirectional sync active by default).







