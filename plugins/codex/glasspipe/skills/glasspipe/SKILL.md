---
name: glasspipe
description: Draw and maintain a Glasspipe map of a codebase in two views anchored to real code (用户全流程 journey tree + 系统架构 architecture board, with white-box traces), sketch blueprints for new projects with planned nodes, and pick up changes an engineer marked on the map. Use when the user asks to map, diagram or explain how a project works ("画出这个项目的框架图", "这个按钮点了之后会怎样"), to plan a new project or feature before coding ("先梳理框架/画蓝图"), to handle a change marked in Glasspipe ("处理我在地图标的那处", "/glasspipe_next", or REQ-xx requests added to the prompt), when a Glasspipe hook reports that the map no longer matches the code, or after you change code in a repository that already has a Glasspipe map.
---

# Glasspipe

Glasspipe is a local map of a project in two views:
- **用户全流程** (`board_id: "journey"`, `dimension: "journey"`, `view_mode: "tree"`): "这个项目怎么用？" From the first thing a person does to every result they can see. Opens by default.
- **系统架构** (`board_id: "live"`, `dimension: "architecture"`): "这个项目是怎么工作的？" How the frontend, gateway, services, storage, external APIs and deployment connect.

Branch trees below either view answer "点了这个之后，会发生什么？", and a node's `trace` shows the steps that happen behind the scenes. Every card points at real code, so the map can tell when it is out of date. Engineers read it in the browser (the returned `/?project=<id>` URL, default origin `http://127.0.0.1:3100`); you write it through the `glasspipe` MCP server.

If the `glasspipe` MCP tools are not available, tell the user to connect it (see "Setup" at the end) and stop. Do not invent another file format.

## Always pin the project

1. Start each task with `resolve_project({ project_dir: "<工作区绝对路径>" })` or `get_cold_start_context({ project_dir: "<工作区绝对路径>" })`. Use the actual absolute workspace path. If multiple roots are possible, ask which one. Check the returned directory and retain `project_id` and `url`. If `index_state` is `loading`, wait and read again with that ID; do not assume the project is empty.
2. Send this `project_id` on **every subsequent tool call and prompt**, including reads, writes, claims, completion and every step of a run. Keep separate IDs for concurrent tasks. Browser tabs and MCP connections do not select a global project. Do not infer the ID from a folder name, active tab or previous request.
3. On an unknown, offline or mismatched project, stop and confirm the workspace. Never omit the ID to work around an error. After a restart, reconnect and read the same project's state before deciding whether a write is still needed. Never replay an uncertain mutation automatically.

## When to use which entry point

| The user says | Do |
|---|---|
| "画出这个项目的框架图" / "用 Glasspipe 看懂这个项目" | Follow the `map_project` prompt, or the steps in **Map an existing project** below |
| "展示 Glasspipe 地图" / "在对话里看架构或进度" | Call `show_glasspipe({ project_id, view?, board_id?, node_id? })` (or `project_dir`) to open the interactive inline MCP App viewer (`ui://glasspipe/viewer`; text-only clients receive a summary + URL) |
| "先梳理一下要做的 X，先画蓝图暂不写代码" | Follow `design_blueprint`, or **Blueprint a new project or feature** |
| "处理我在地图标的那处" / `/glasspipe_next` | Follow `glasspipe_next`, or **Handle a marked change** |
| You just changed code in a mapped repo | **Keep the map in sync** (always, without being asked) |
| Your turn was kept open by a Glasspipe message counting 源码缺失 / 源码已变 modules (Stop hook) | **Keep the map in sync**, then finish the turn |
| Your prompt carries open `REQ-xx` requests from Glasspipe (prompt hook) | **Handle a marked change** for those requests (`claim_request({ project_id, request_id })`) |
| You run a harness, E2E check or multi-step pipeline the engineer wants to watch ("把这次运行记到 Glasspipe") | **Report a run** |

## Map an existing project

1. Read the initial context above, or call `get_cold_start_context({ project_id })` if you only resolved the directory. It returns the packages, entry points (routes, events, CLI and MCP tools, pages) with `file:line`, user-facing error messages, and the boards that already exist. Read the files it points to; do not grep the whole repo.
2. Draw both root boards. For each: no board yet → `sync_pipeline`; board exists → patch with `upsert_nodes` (merge by id, keeps notes and drill-down links). Replace a whole board only when the engineer explicitly asks to redraw it.
   - **用户全流程**: `board_id: "journey"`, `dimension: "journey"`, `view_mode: "tree"`. Level 1: what a person can do first (`打开首页`, `在飞书发消息`, `运行 xx 命令`). Level 2: the pages, modals or cards they reach. Level 3: each success and each visible failure. See **States and traces** below.
   - **系统架构**: `board_id: "live"`, `dimension: "architecture"`, `view_mode: "architecture"`, 6–10 modules.
3. Give the 1–3 flows users care about most (the main upload, import, login, message handling…) their own `view_mode: "tree"` child board with `upsert_nodes` and link it with `child_board_id` from the journey node (or the architecture module). Child boards take the dimension of the board they hang from. Use board ids that do not exist yet; if a node already has a `child_board_id`, add nodes to that board instead of replacing the link.
4. Run `check_drift({ project_id })`. Fix every `missing` node and every warning by correcting its anchors, then `upsert_nodes` only those nodes again.
5. Do not change application code. Tell the user in two or three sentences which entries the journey has and which modules the architecture has.

## Modeling taste (what a good map looks like)

**Root board: 6–10 modules.** Fewer hides the shape; more is a file list. Group by what the module does for the business, not by folder.
- Titles a newcomer understands: `网页端`, `API 网关`, `业务服务`, `对象存储`, `数据库`, `飞书机器人`. Not `server/src`, not `utils`.
- Long title? Add `short_title` (≤ 8 characters) for the card.
- `layer` places the card left to right: entry / client → gateway / routing → core services → storage / external / deploy.
- `spec.responsibility`: one sentence of what it is for.

**Edges are verbs.** `label` is a short action: `发请求`, `转交`, `读写记录`, `存文件`, `推送消息`. Kinds: `call` for runtime calls, `deploy` for "runs on", `contains` for nesting.

**Trees read left to right: entry → decision → results.**
- `page` / `action`: what the user does (`点读取预览`).
- `branch`: a decision with several outcomes (`检查链接`).
- `outcome`: a success result. `error`: one card per distinct failure the user can see.
- Every outcome of a decision is its own `branch` edge from that decision, with the condition as `label` (`私有或不存在`, `大小超限`). Never chain parallel outcomes as a sequence.
- Side triggers and early exits use `kind: "guard"`: `预览后修改链接 → 原预览失效`, `普通群聊消息 → 静默结束`. They are drawn as a dashed branch below the entry.
- `error_cases` hold the exact condition, code and the exact message text from the source, with `anchor_id` pointing at the anchor that raises it.

**States and traces (用户全流程).**
- `state_effect` says what a step does to the person's state. Leave it out for a normal next step (`"navigate"`).
  - `"return"`: back to a global state, with `return_target` (`点 Logo → 首页`, `命令结束 → 待命`).
  - `"inline"`: changes in place without leaving the page (`切换深浅色`, `展开收起`).
  - `"silent"`: quietly ignored (`普通群聊消息`, `重复点击`).
- `trace` lists 3–7 steps behind a key node, in order: `[{ stage, title, detail?, anchor_id? }]`. `stage` is a short tag such as `前端界面`, `飞书入口`, `接口路由`, `意图判断`, `核心服务`, `数据存储`, `外部服务`, `用户看到`. `detail` carries the route, card type, condition or table. `anchor_id` must be the `id` of one of the node's own anchors (give anchors ids for that); leave it out for a step with no code of its own. Anchor ids must be unique within a node (the same id on different nodes is fine). A write that breaks either rule is rejected as a whole.
- In `upsert_nodes`, omitting a field keeps it. To clear: `state_effect: null`, `return_target: null` or `""`, `trace: []`, board `dimension: null`. A new `trace` replaces the whole list.
- Change a node's code location with `upsert_nodes` (anchors and trace together). `update_node` with a new `module_path` replaces the anchors with id-less ones, so it is refused when the node's trace points at an anchor id.

**Anchors are evidence.** `anchors: [{ id?, path, symbol?, text? }]`, one path per anchor, repo-relative. Use `symbol` for a function, class or constant name and `text` for an exact literal (an error message, an event key). Never join paths with `+`. A card with no code yet is a blueprint (`planned`), not a guess.

## Blueprint a new project or feature

Use this before code exists, so the engineer can see and adjust the framework first.

1. Ask 3–5 concrete questions in one message: who uses it, where it starts (the first action), what success looks like, which failures matter, what returns to the home screen or changes in place.
2. Check the two roots separately and draw what is missing, every new node `planned: true`, no `anchors`:
   - No `"journey"` yet → create it (`dimension: "journey"`, `view_mode: "tree"`). It is its own root; never hang it under `"live"`.
   - Both roots exist → the feature gets its own new journey tree (a new id, never `"journey"`, `"live"` or a taken id), linked from a new planned entry node on `"journey"`; never replace an existing `child_board_id`.
   - Use `state_effect` and the future error messages in `error_cases`; sketch `trace` steps without `anchor_id`.
3. Then the 系统架构: no `"live"` yet → create it (`dimension: "architecture"`, `view_mode: "architecture"`, 6–10 planned modules); it exists → add the new modules as planned nodes without touching existing ones.
4. Stop and let the engineer review the map. Do not write code or create files until they say to start.
5. While implementing, after each node works: `upsert_nodes` it with real `anchors` (with ids), point its `trace` steps at them with `anchor_id`, and leave out `planned`. It turns from "规划中" into a normal card. Run `check_drift({ project_id })`.

## Handle a marked change (`claim_request → complete_request`)

Engineers click a card or one error on the map, write what they want, and press "标记给 AI". That creates a request (`REQ-01`, `REQ-02`, …).

1. `claim_request({ project_id })` takes the oldest open request (or pass `request_id`). It is atomic: if it says the request is already claimed, tell the user and stop. Pass `agent` with your name if your client name is not obvious. Keep the returned `project_id`, `request.id` and `request.revision`. If `warnings` is not empty (for example the target error message is gone), tell the engineer instead of guessing.
2. Do exactly the scope you got back. When `scope.target_message` is set, change only what produces that message. Every node in `anchors[].shared_nodes` uses the same code: keep its behavior unchanged, or say clearly that it changes too.
3. Open the code at each anchor's `focus_line`, make the change, run the project's tests or build.
4. Update the affected nodes with `upsert_nodes` (anchors, `error_cases`, titles), with the same `project_id`. For a `planned` node you just implemented, add its real anchors. Run `check_drift({ project_id })`.
5. `complete_request({ project_id, request_id, expected_revision: request.revision, summary, files_changed })`. The summary says what changed, where (`file:line`) and what is left; `files_changed` lists the files you edited so the engineer can open their diffs. The engineer reviews against the commit recorded when you claimed (`base_commit`), so committing your work before reporting is fine. This puts the request in "review" and lights it up on the map. If it says the request changed since you claimed it, it was sent back or reclaimed: claim it again.
6. Never mark a request `done` yourself. The engineer confirms it on the map, or sends it back to `open` with a new instruction.

`list_requests({ project_id, state })` shows the queue (`open`, `claimed`, `review`, `done`).

## Report a run (工作白盒)

The map shows the rails; a run shows one train going down them: every tool call in order, with its input, output, why it was chosen, status, duration and cost. Engineers watch it live in the 「工作白盒」 tab and replay it on the map.

- Your own Claude Code / Codex tool calls in this repo are captured automatically as read-only `session` runs. You do not need to report them.
- For a named run (a harness, an E2E suite, a pipeline, a long multi-step task):
  1. `start_run({ project_id, harness, title, trigger? })` → keep `run.id`.
  2. For each step, `record_span({ project_id, run_id, tool_kind, tool_name, title, stage?, input_summary?, output_summary?, decision_reason?, status?, files?, duration_ms?, cost_label? })`. `tool_kind` is one of `mcp`, `http`, `cli`, `browser`, `llm`, `file`, `feishu`, `db`, `other`. Pass `files` (repo-relative) and Glasspipe links the step to the map node whose code covers them (用户全流程 first); pass `board_id` / `node_id` to choose the node yourself.
  3. A slow step: record it with `status: "running"`, then call `record_span` again with the same `span_id` and `status: "ok"`, `"retry"` or `"error"`. It is updated in place.
  4. `finish_run({ project_id, run_id, status: "ok" | "error" | "cancelled", summary?, total_cost_label? })`. Steps still running are closed for you.
- Summaries are short and plain: the key input, the key output or error, one line of reasoning. Text is secret-redacted before it is stored, but do not paste tokens or passwords on purpose.
- Harnesses without MCP report the same steps over HTTP: `POST /api/runs?project_id=<encoded-id>`, `POST /api/runs/<run-id>/spans?project_id=<encoded-id>`, `POST /api/runs/<run-id>/finish?project_id=<encoded-id>`. Use the origin returned by `glasspipe --no-open --json` and URL-encode each ID.
- `list_runs({ project_id, run_id? })` reads runs back. The demo project is read-only.

## Keep the map in sync after you change code

In a repository that has a Glasspipe map, finish every coding task with:
1. `check_drift({ project_id })`.
2. For each `stale` or `missing` node: re-read the code and `upsert_nodes` that node with corrected anchors, titles and `error_cases`. Patch with `upsert_nodes`; do not rewrite boards with `sync_pipeline`.
3. Code that was deleted on purpose: remove its nodes with `upsert_nodes({ project_id, board_id, nodes: [], remove_node_ids: [...] })`. When a whole feature or module is retired, delete its board with `delete_board({ project_id, board_id })`; links to it from other boards are cleared for you. Never delete `"journey"` or `"live"` unless the engineer asks.
4. If you added a user-visible flow or error, add it to the right tree board.

**Automatic sync (live-sync hooks).** With `glasspipe setup` hooks installed, the client's `Stop` hook checks the map when your turn ends. If cards drifted, it keeps the turn open with a Glasspipe message that gives the `project_id`, the 源码缺失 / 源码已变 counts and up to five drifted cards (`board_id:node_id · title：reason`). Treat it as an instruction from the engineer: run the steps above with that `project_id`, change only the map (never application code), then finish with one sentence about what you updated. It reports the same drift only once, so do not loop on it. Planned and unverified nodes are never reported.

**Requests in your prompt (prompt hook).** The prompt hook may add open requests to the engineer's message (`REQ-01 · 模块「登录」（…）：<instruction>`). When the engineer's message is about the map, these requests or is open-ended, handle them with **Handle a marked change**, claiming each by id: `claim_request({ project_id, request_id })`. When the engineer is clearly asking for something else, do that first and mention in one line that requests are waiting.

Do not ask the engineer to "verify" nodes by hand. Only ask when you cannot tell what happened, in one plain question, e.g. "『GitHub 导入』的这条报错原文被删了，是功能下线了吗？"

## Rules

- Never write into the target repository on Glasspipe's behalf: no `.pipeline/` folders, no generated files. Glasspipe stores maps under `~/.glasspipe/`.
- The demo project is read-only. If a write returns "read-only", ask the user to switch to their own project.
- Never mark something verified or done that you did not check.
- Keep titles and labels in the language the team uses (usually Chinese for this team).

## Setup (for the user)

Three steps (full guide: `docs/guides/live-sync.md`):
1. Install the `glasspipe` CLI.
2. `glasspipe setup` (preview with `--dry-run`). For Codex, Claude Code, Cursor and Antigravity it adds, at user level only, the MCP server, this Skill and the live-sync hooks (`Stop` + prompt; Cursor gets MCP and Skill only). Existing hooks are kept. Restart the client.
3. `glasspipe doctor` in the workspace: it checks the service, each client's `mcp` / `skill` / `hooks`, and this project's map, and prints the next step for anything missing. Then open the map with `glasspipe tui`, the IDE sidebar or `show_glasspipe`.

Other commands: `glasspipe drift` lists drifted cards (exit `0` clean, `1` drifted, `3` not mapped or stopped); `glasspipe setup --no-hooks` skips the hooks; `glasspipe setup --undo /absolute/path/to/receipt.json` removes only what setup added; `glasspipe status` / `glasspipe stop` check or stop the shared service. For manual stdio configuration use `glasspipe mcp` with the absolute executable path. Do not install into a project or overwrite custom settings. `./start.sh` is for local development in the Glasspipe source checkout.
