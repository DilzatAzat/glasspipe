# Four Daily Workflows

**English** &nbsp;|&nbsp; [简体中文](zh/workflows.md) &nbsp;|&nbsp; [← Back to README](../../README.md)

Every Glasspipe surface—Terminal 2D TUI, VS Code / Cursor sidebar, MCP Apps chat, and browser—shares the same live state. Here are the four workflows teams use day to day.

With the live-sync hooks installed by `glasspipe setup` (Codex CLI, Claude Code and Antigravity), two of these workflows need less from you: new drift has the AI check the code and update the map before its turn ends, and a request you queue on a card is attached to the AI's next prompt as reference. The AI still follows what you ask in that prompt. See **[Live Sync](live-sync.md)**.

---

## Workflow 1: Understand an Unfamiliar Codebase in 3 Minutes

### Step 1 — Ask your AI to map the repo
In any connected AI client (Claude Code, Codex, Cursor, Antigravity, Claude Desktop), send:

> *"Map this project's architecture and core user flows in Glasspipe."*

*(Or invoke the MCP prompt `map_project`.)*

What happens:
1. The agent calls `get_cold_start_context({ project_dir })` to get packages, routes/commands, and error literals in one call.
2. It creates two root boards:
   - **User Flows** (`journey`): starts from what a user does first and branches into every visible success and error outcome, with behind-the-scenes `trace` steps.
   - **System Architecture** (`live`): 6–10 functional modules left-to-right with verb-labeled edges.
3. It runs `check_drift({ project_id })` to verify every card against real source files.

### Step 2 — Explore & search by real error text
- Click or press `Enter` on any `+N` card to drill into its sub-flow.
- Press `/` (TUI) or `⌘K` (IDE / MCP App / Web) and paste an exact error message from a user bug report or log line to jump directly to the branch and source line that raises it.

<p align="center">
  <img src="../assets/preview-journey.png" alt="User flow branch tree with exact error cases" width="100%" />
</p>

---

## Workflow 2: Sketch a Blueprint Before Writing Code

Before building a new feature or service, align visually so you do not rewrite half the implementation later.

### Step 1 — Ask your AI to draw `planned` cards
> *"Use Glasspipe to sketch the modules and error branches for [Feature X] first. Don't write code yet."*

*(Or invoke the MCP prompt `design_blueprint`.)*

The agent asks 3–5 clarifying questions (entry trigger, success state, key failures, returns/inline toggles), then draws dashed **Planned** (`规划中`) cards with no code files yet.

### Step 2 — Review, adjust, then implement
- Inspect the planned tree and architecture together. Mark adjustments directly on the cards.
- As each module or branch is implemented, the agent updates that card via `upsert_nodes` with real file/symbol references—automatically turning it from dashed **Planned** into a verified live card.

---

## Workflow 3: Point-and-Click AI Edits & `git diff` Review

Instead of describing file paths and branch conditions in long paragraphs, point directly at the branch on the map.

### Step 1 — Mark what to change
1. Select a module, step, or single error case in the **TUI (`r`)**, **IDE Sidebar**, **MCP App**, or **Browser**.
2. Type the exact change (for example: *"Tell the user to check the repo URL and branch before mentioning permissions"*).
3. Click **Mark for AI** (creates `REQ-01`). In MCP Apps you can also click **Send to Chat** (`发回对话`).

### Step 2 — Let any connected AI handle it
In Claude Code, Codex, Cursor, or Antigravity, say:

> *"Handle the change I marked in Glasspipe."*

*(Or run `/glasspipe:glasspipe_next`.)*

The agent calls `claim_request` atomically (so two agents never grab the same item), edits only the targeted scope, syncs affected map cards, and calls `complete_request`.

With the live-sync hooks, the prompt hook attaches the first five open requests (`REQ-01 · 模块「…」：…`) to your next prompt as reference, so you can just say *"处理 REQ-01"*. The agent claims a request only when you ask for it; a question about the map is answered without claiming anything or changing code. Mentioning Glasspipe, the map or `REQ-xx` attaches the same five again in the session; it does not add a request outside them. With more than five open, the agent finds the one you mean with `list_requests`.

### Step 3 — Inspect `git diff` and approve or reopen
The card lights up as waiting for review. Open its unified `git diff` (`g` in TUI, or click diff in IDE/MCP App/Web):
- Looks right → **Approve** (`a` in TUI) → marks `REQ-01` done.
- Needs another pass → **Request Changes** (`x` in TUI) → reopens the request with clear feedback.

---

## Workflow 4: Watch AI Agents & Custom Test Harnesses (Work View)

<p align="center">
  <img src="../assets/preview-work.png" alt="Work view showing macro phases and touched modules" width="100%" />
</p>

### Automatic local agent capture (zero setup)
When you run **Claude Code** or **Codex CLI** in a mapped repository, Glasspipe reads local session logs read-only and groups tool calls into clean phases (`Explore → Implement → Verify`) and touched business modules. Raw shell commands stay collapsed unless you press `e` (TUI) or expand the details drawer.

Click any touched module to jump straight to its card on the map or submit a follow-up intervention request.

### Reporting custom E2E suites, CI scripts, or agents
Use MCP tools (`start_run` → `record_span` → `finish_run`) or send loopback HTTP requests from any script:

```bash
set -euo pipefail
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

# 1. Start a run
RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"Import Flow Regression"}' \
  | jq -er '.run.id | @uri')

# 2. Record steps (including `files` links the step to matching map cards automatically)
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"Verify 404 handling","status":"ok","files":["src/routes/import.ts"],"duration_ms":142}'

# 3. Finish the run
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"status":"ok","summary":"All 404 and permission checks passed"}'
```

Secrets/tokens in text summaries are redacted automatically before saving to `~/.glasspipe/projects/<id>/runs.json` (up to 30 persisted runs per project).
