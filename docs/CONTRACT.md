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
