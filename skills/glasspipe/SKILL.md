---
name: glasspipe
description: Draw and maintain a Glasspipe map of a codebase (architecture board + branch trees anchored to real code), sketch blueprints for new projects with planned nodes, and pick up changes an engineer marked on the map. Use when the user asks to map, diagram or explain how a project works ("画出这个项目的框架图", "这个按钮点了之后会怎样"), to plan a new project or feature before coding ("先梳理框架/画蓝图"), to handle a change marked in Glasspipe ("处理我在地图标的那处", "/glasspipe_next"), or after you change code in a repository that already has a Glasspipe map.
---

# Glasspipe

Glasspipe is a local map of a project: one architecture board that answers "这个项目是怎么工作的？", and branch trees that answer "点了这个之后，会发生什么？". Every card points at real code, so the map can tell when it is out of date. Engineers read it in the browser (`http://localhost:5173`); you write it through the `glasspipe` MCP server.

If the `glasspipe` MCP tools are not available, tell the user to connect it (see "Setup" at the end) and stop. Do not invent another file format.

## Always pin the project

Every Glasspipe tool takes an optional `project_id`. Get it once at the start of a task (from `get_cold_start_context` or `claim_request`) and pass it on **every** later call of that task. The engineer may switch projects in the browser while you work; without `project_id` your writes would follow the browser to the other project. If a call fails with an unknown `project_id`, stop and ask; do not drop the argument to make it work.

## When to use which entry point

| The user says | Do |
|---|---|
| "画出这个项目的框架图" / "用 Glasspipe 看懂这个项目" | Follow the `map_project` prompt, or the steps in **Map an existing project** below |
| "先梳理一下要做的 X，先画蓝图暂不写代码" | Follow `design_blueprint`, or **Blueprint a new project or feature** |
| "处理我在地图标的那处" / `/glasspipe_next` | Follow `glasspipe_next`, or **Handle a marked change** |
| You just changed code in a mapped repo | **Keep the map in sync** (always, without being asked) |

## Map an existing project

1. Call `get_cold_start_context` first and keep its `project_id`. It returns the packages, entry points (routes, events, CLI and MCP tools, pages) with `file:line`, user-facing error messages, and the boards that already exist. Read the files it points to; do not grep the whole repo.
2. Root board `board_id: "live"`, `view_mode: "architecture"`:
   - No map yet: write it with `sync_pipeline`.
   - A map already exists: patch it with `upsert_nodes` (merge by id, keeps notes and drill-down links). Replace a whole board with `sync_pipeline` only when the engineer explicitly asks to redraw it.
3. Pick the 1–3 flows users care about most (the main upload, import, login, message handling…). Write each as a `view_mode: "tree"` board with `upsert_nodes`, and link it from its module with `child_board_id`. Use board ids that do not exist yet; if a module already has a `child_board_id`, add nodes to that board instead of replacing the link.
4. Run `check_drift`. Fix every `missing` node and every warning by correcting its anchors, then `upsert_nodes` only those nodes again.
5. Do not change application code. Tell the user in two or three sentences which modules and which flows you drew.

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

**Anchors are evidence.** `anchors: [{ id?, path, symbol?, text? }]`, one path per anchor, repo-relative. Use `symbol` for a function, class or constant name and `text` for an exact literal (an error message, an event key). Never join paths with `+`. A card with no code yet is a blueprint (`planned`), not a guess.

## Blueprint a new project or feature

Use this before code exists, so the engineer can see and adjust the framework first.

1. Ask 3–5 concrete questions in one message: who uses it, where it starts, what success looks like, which failures matter.
2. Write the modules with `upsert_nodes`, every node `planned: true`, no `anchors`. New project → `board_id: "live"`; new feature in a mapped project → its own new board (an id that is not taken yet), linked from the related module with `child_board_id`. If that module already links somewhere, add a new planned entry node that links to your board instead of replacing the existing link.
3. Draw the key 1–2 flows as `view_mode: "tree"` boards, also `planned: true`, with the future error messages in `error_cases`.
4. Stop and let the engineer review the map. Do not write code or create files until they say to start.
5. While implementing, after each module works: `upsert_nodes` that node with real `anchors` and without `planned`. It turns from "规划中" into a normal card. Run `check_drift`.

## Handle a marked change (`claim_request → complete_request`)

Engineers click a card or one error on the map, write what they want, and press "标记给 AI". That creates a request (`REQ-01`, `REQ-02`, …).

1. `claim_request({ project_id })` takes the oldest open request (or pass `request_id`). It is atomic: if it says the request is already claimed, tell the user and stop. Pass `agent` with your name if your client name is not obvious. Keep the returned `project_id`, `request.id` and `request.revision`. If `warnings` is not empty (for example the target error message is gone), tell the engineer instead of guessing.
2. Do exactly the scope you got back. When `scope.target_message` is set, change only what produces that message. Every node in `anchors[].shared_nodes` uses the same code: keep its behavior unchanged, or say clearly that it changes too.
3. Open the code at each anchor's `focus_line`, make the change, run the project's tests or build.
4. Update the affected nodes with `upsert_nodes` (anchors, `error_cases`, titles), with the same `project_id`. For a `planned` node you just implemented, add its real anchors. Run `check_drift`.
5. `complete_request({ project_id, request_id, expected_revision: request.revision, summary, files_changed })`. The summary says what changed, where (`file:line`) and what is left; `files_changed` lists the files you edited so the engineer can open their diffs. The engineer reviews against the commit recorded when you claimed (`base_commit`), so committing your work before reporting is fine. This puts the request in "review" and lights it up on the map. If it says the request changed since you claimed it, it was sent back or reclaimed: claim it again.
6. Never mark a request `done` yourself. The engineer confirms it on the map, or sends it back to `open` with a new instruction.

`list_requests({ state })` shows the queue (`open`, `claimed`, `review`, `done`).

## Keep the map in sync after you change code

In a repository that has a Glasspipe map, finish every coding task with:
1. `check_drift`.
2. For each `stale` or `missing` node you caused: re-read the code and `upsert_nodes` that node with corrected anchors, titles and `error_cases`. Patch with `upsert_nodes`; do not rewrite boards with `sync_pipeline`.
3. If you added a user-visible flow or error, add it to the right tree board.

Do not ask the engineer to "verify" nodes by hand. Only ask when you cannot tell what happened, in one plain question, e.g. "『GitHub 导入』的这条报错原文被删了，是功能下线了吗？"

## Rules

- Never write into the target repository on Glasspipe's behalf: no `.pipeline/` folders, no generated files. Glasspipe stores maps under `~/.glasspipe/`.
- The demo project is read-only. If a write returns "read-only", ask the user to switch to their own project.
- Never mark something verified or done that you did not check.
- Keep titles and labels in the language the team uses (usually Chinese for this team).

## Setup (for the user)

Start Glasspipe on the project: `./start.sh /path/to/project` in the Glasspipe repo. Then connect your AI tool:

- Claude Code: `claude mcp add --transport http glasspipe http://localhost:3100/mcp`
- Codex: `codex mcp add glasspipe --url http://localhost:3100/mcp`
- Cursor: add `{ "mcpServers": { "glasspipe": { "url": "http://localhost:3100/mcp" } } }` to `.cursor/mcp.json`

Install this skill by copying `skills/glasspipe/` into `~/.claude/skills/` (Claude Code) or `~/.agents/skills/` (Codex).
