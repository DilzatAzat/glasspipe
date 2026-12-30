<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.svg">
  <img alt="Glasspipe — See how a repo actually works, point at what to change, and review the diff" src="docs/assets/hero-light.svg" width="100%">
</picture>

<br />

**English** &nbsp;|&nbsp; [简体中文](README_zh.md) &nbsp;|&nbsp; [繁體中文](docs/i18n/README.zh-TW.md) &nbsp;|&nbsp; [日本語](docs/i18n/README.ja.md) &nbsp;|&nbsp; [한국어](docs/i18n/README.ko.md) &nbsp;|&nbsp; [Español](docs/i18n/README.es.md)

<br />

[![Version](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#where-it-runs">Where It Runs</a> ·
  <a href="#install">Install</a> ·
  <a href="#connect-an-ai-client">Connect AI</a> ·
  <a href="#common-workflows">Workflows</a> ·
  <a href="#reference">Reference</a> ·
  <a href="#development">Development</a>
</p>

</div>

---

Glasspipe keeps an interactive map of a repository tied to real source lines. It shows how a user moves through the software (every branch and error message), how services and storage connect, and what your AI coding agent is currently modifying.

Glasspipe plugs straight into the tools you already use—as a **VS Code / Cursor extension**, an **MCP & MCP Apps plugin** for Claude / Codex / Antigravity, and a **terminal client** (`glasspipe tui`). It needs no separate browser window and no extra LLM API key, reads your repository read-only, and keeps its own data in `~/.glasspipe/` without adding any files to your project.

---

<h2 id="quick-start">Quick Start: 3 Steps, Live Sync Included</h2>

```bash
# 1. Install the CLI (Node.js 20.19+ and Git)
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. Add MCP + Skill + live-sync hooks to your AI clients, then restart them
glasspipe setup

# 3. In your project: check everything is connected, then open the map
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

After these three steps the map and the code are connected in both directions (hooks: Codex CLI, Claude Code and Antigravity; Cursor: MCP + Skill only):
- **Code changes → map updates.** The first time a finished AI turn leaves new drift, the `Stop` hook has the same AI run `check_drift` and fix those cards before it hands back control. It only checks the code and updates the map, never application code.
- **Mark the map → the AI sees it.** A change you queue on a card (`REQ-01`) is attached to your next message as reference. The AI still does what you ask; it claims a request only when you ask for it, e.g. *"处理 REQ-01"*.

`glasspipe doctor` checks the config. Live sync also needs the service running, a map for the project and a connected client; Codex asks you to approve the new hooks on its first start. Out-of-date cards are marked on every surface (`源码缺失` / `源码已变`) and `glasspipe drift` lists them. Upgrading from an older Glasspipe: start with `glasspipe setup --dry-run`. Full guide: **[Live Sync](docs/guides/live-sync.md)**.

---

<h2 id="screenshots">Screenshots</h2>

### 1. Inside VS Code / Cursor (Sidebar `.vsix`)
Lives in the left Activity Bar next to your code. Inspect any step or module, check its impact lines, and click **Open in Editor** (`在编辑器打开`) to jump straight to that line—or submit change requests and review `git diff` without leaving the IDE.

<p align="center">
  <img src="docs/assets/preview-vscode.png" alt="Glasspipe sidebar inside VS Code and Cursor jumping directly to a source line" width="100%" />
</p>

### 2. Inside Claude / AI Chat (MCP Apps `ui://`)
When your AI client supports MCP Apps (Claude Desktop, Cursor, VS Code Chat), calling `show_glasspipe` renders `ui://glasspipe/viewer` directly inside the conversation with automatic dark/light theme sync and a **Send to Chat** (`发回对话`) button on every node.

<p align="center">
  <img src="docs/assets/preview-claude-chat.png" alt="Glasspipe MCP Apps view embedded inline inside an AI chat conversation" width="100%" />
</p>

### 3. Inside Terminal (`glasspipe tui`)
Renders the full 2D architecture, flow trees, and agent runs inside a terminal pane (Ghostty / tmux) with mouse clicks, wheel scrolling, spatial arrow navigation, and modal views for source lines (`v`), unified `git diff` (`g`), and change requests (`r`).

<p align="center">
  <img src="docs/assets/preview-tui.png" alt="Glasspipe terminal 2D TUI in tmux" width="100%" />
</p>

### Three Connected Views (Full-Canvas Breakdown)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>User Flows &amp; Error Branches</strong><br />
      <sub>Start from a user action and expand into success outcomes, error messages, guard branches, and exact code lines.</sub>
      <br /><br />
      <img src="docs/assets/preview-journey.png" alt="User flow branch tree with error cases" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>System Architecture</strong><br />
      <sub>Modules arranged left-to-right by layer with call/deploy edges, drill-down <code>+N</code> sub-flows, and planned cards.</sub>
      <br /><br />
      <img src="docs/assets/preview-arch.png" alt="System architecture orthogonal map" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>Agent &amp; Harness Runs</strong><br />
      <sub>Groups raw CLI and tool calls into readable phases (explore, implement, verify) and affected modules, with raw steps collapsed until you need them.</sub>
      <br /><br />
      <img src="docs/assets/preview-work.png" alt="Macro work phases and touched modules" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="where-it-runs">Where It Runs</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/surfaces-light.svg">
  <img alt="Glasspipe core connecting VS Code and Cursor sidebar, AI chat MCP Apps, and terminal TUI" src="docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| Surface | Best when you use | What you can do there | How to open |
|---|---|---|---|
| **Terminal TUI** | tmux, Ghostty, Claude Code, Codex CLI | Browse 2D architecture/flow/work views, click or use arrows, inspect source (`v`) and `git diff` (`g`), queue requests (`r`), approve/reopen (`a`/`x`), search (`/`) | `glasspipe tui` |
| **IDE Sidebar** | VS Code (`^1.85`), Cursor | Follow active workspace or pick a multi-root folder, click any file reference to jump to the line in the editor, submit requests, review `git diff`, rescan | Install `extensions/vscode/glasspipe-1.3.0.vsix` |
| **MCP Apps (`ui://`)** | Claude Desktop, Cursor, VS Code Chat | Render `ui://glasspipe/viewer` (`text/html;profile=mcp-app`) inline in chat with dark/light host theme sync and a **Send to Chat** (`ui/message`) button; zero external network requests from the iframe | Call MCP tool `show_glasspipe` |
| **Browser** *(optional)* | Full-screen inspection or comparing two repos side by side | One project per tab (`/?project=<id>`), `⌘K` search, run replay | `glasspipe` |

### Step-by-Step Guides
- **[Live Sync: 3-Step Setup](docs/guides/live-sync.md)** — `glasspipe setup` → `glasspipe doctor`, automatic map updates after code changes, map requests delivered to the AI, and troubleshooting (`--no-hooks`, `--undo`, `glasspipe drift`).
- **[Terminal 2D TUI & tmux 4-Pane Guide](docs/guides/terminal-tui.md)** — launch options, mouse & keyboard shortcuts, `Ctrl-b z` zoom, and troubleshooting.
- **[VS Code & Cursor Sidebar Guide](docs/guides/ide-sidebar.md)** — `.vsix` install, multi-root workspace switching, jump-to-line, and in-sidebar diff review.
- **[MCP Apps Inline Chat Guide (`ui://`)](docs/guides/mcp-apps.md)** — calling `show_glasspipe`, dark/light theme sync, "Send to Chat", and sandbox guarantees.
- **[Connecting AI Clients](docs/guides/ai-clients.md)** — `glasspipe setup`, `--undo`, Codex / Claude Code / Antigravity plugins, and manual Claude Desktop config.
- **[Four Daily Workflows](docs/guides/workflows.md)** — mapping unfamiliar repos, blueprinting before coding, marking changes + reviewing diffs, and reporting custom Harness runs.

### Practical Constraints
- **No repo pollution**: Maps, change requests, and run history live under `~/.glasspipe/projects/<id>/`. Nothing is written to the observed repo.
- **Read-only file sandbox**: Source preview and `git diff` stay inside the project root and block `..`, escaping symlinks, `.env*`, `.pem`, and `.key` files. Secrets in recorded run logs are redacted before saving.
- **No extra API keys**: Glasspipe itself never calls an external LLM. It extracts routes, entry points, and error literals directly from your files and works through whichever AI client you already connect over MCP.

---

<h2 id="install">Install</h2>

Requires Node.js `20.19+` (or `22.12+`) and Git.

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

Run it in any repository:

```bash
cd /path/to/your/project

glasspipe tui           # Interactive 2D TUI in the current terminal
glasspipe tui --once    # Render one frame to stdout and exit
glasspipe               # Optional: open in browser
glasspipe doctor        # Check service, AI clients and this project's map
glasspipe drift         # List cards that no longer match the code
glasspipe status        # Check running status
glasspipe stop          # Stop the shared Glasspipe engine cleanly
```

If you work in tmux with CLI agents, a 4-pane split works well: keep your main agent top-left (65% height), `glasspipe tui` bottom-left (35% height), and Claude Code / Codex stacked on the right (50% height each). Press `Ctrl-b z` in the TUI pane whenever you want a full-screen look at a large graph.

---

<h2 id="connect-an-ai-client">Connect an AI Client</h2>

### Option 1: `glasspipe setup` (recommended)
`glasspipe setup` detects installed clients and adds the MCP server, the Skill and the live-sync hooks, editing only **user-level** config files. It preserves JSONC/TOML formatting and existing hooks, skips identical entries, refuses to overwrite conflicting configs, and prints a receipt path for `--undo`. Restart the clients afterwards and run `glasspipe doctor`.

```bash
glasspipe setup --dry-run                       # Preview changes without writing
# Pick one:
glasspipe setup                                 #   MCP + Skill + live-sync hooks (default)
glasspipe setup --no-hooks                      #   MCP + Skill only (does not remove installed hooks)
# Optional:
glasspipe setup --client codex,claude,cursor,agy  # limit to some clients
glasspipe setup --undo /path/to/receipt.json    # Revert untouched entries
glasspipe doctor                                # Check service, clients and this project's map
```

| Client | MCP config | Skill directory | Live-sync hooks |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop / others** | Stdio command `glasspipe`, args `["mcp"]` | Supports `show_glasspipe` + `ui://glasspipe/viewer` | — |

### Option 2: Plugin Marketplaces
*(Pick either `glasspipe setup` or a plugin package per client so `glasspipe` is not registered twice.)*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

For **Antigravity**, install from `plugins/antigravity/glasspipe/` (`agy plugin validate --strict ./plugins/antigravity/glasspipe`).

### Option 3: VS Code / Cursor Extension (`.vsix`)
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor: cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="common-workflows">Common Workflows</h2>

### Read an unfamiliar codebase
Ask your AI client:
> "Map this project's architecture and core user flows in Glasspipe."

The agent calls `get_cold_start_context` to fetch entry points and error strings without grepping the whole repo, writes both the **User Flows** and **Architecture** boards, and runs `check_drift` to verify that every card points at real code. In an MCP Apps host, ask *"Show the Glasspipe map for this project"* to open it directly in the thread.

### Sketch before writing code
> "Use Glasspipe to sketch the modules and error branches for [feature X] first. Don't write code yet."

The agent creates dashed `planned` cards with no code links yet. Adjust the structure together on the map; once code is written and linked, those cards switch to normal verified cards.

### Ask AI to change a specific branch and review the diff
1. Pick a node or a single error case in the TUI (`r`), IDE sidebar, MCP App, or browser.
2. Write what should change and submit it to the queue (in MCP Apps you can also send it straight back to the chat).
3. In any connected AI client, say *"Handle the change I marked in Glasspipe"* (or run `/glasspipe:glasspipe_next`).
4. The agent claims the request (`REQ-01`), edits that scope, updates the map, and reports back. Inspect the unified `git diff` right on the card and click **Approve** (`a`) or **Request Changes** (`x`).

### Watch agent runs or custom test harnesses
**Claude Code** and **Codex CLI** sessions are picked up automatically and grouped into phases and affected modules. For your own E2E suites or scripts, report runs via MCP (`start_run` / `record_span` / `finish_run`) or HTTP:

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"Import Flow Regression"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"Check 404 handling","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="reference">Reference</h2>

<details>
<summary><strong>MCP Resources, Prompts &amp; Tools</strong></summary>

<br />

| Kind | Name | What it does |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | Single-file MCP Apps HTML viewer (`text/html;profile=mcp-app`) |
| Prompt | `map_project` | Map an existing repository (user flows + architecture) |
| Prompt | `design_blueprint` | Sketch `planned` boards before implementation |
| Prompt | `glasspipe_next` | Claim, implement, sync, and report back on the next queued request |
| Tool | `show_glasspipe` | Open the inline MCP App viewer (`_meta.ui.resourceUri`) with a short text fallback |
| Tool | `resolve_project` | Resolve an absolute workspace directory to a `project_id` and loopback URL |
| Tool | `get_cold_start_context` | Return packages, entry points, error literals, and unmapped hot files |
| Tool | `sync_pipeline` / `upsert_nodes` | Replace or incrementally update boards, nodes, edges, and behind-the-scenes traces |
| Tool | `check_drift` / `get_pipeline_context` | Check cards against current source files, or read full node context |
| Tool | `delete_board` | Delete a board that is no longer needed and clear links to it |
| Tool | `list_requests` / `claim_request` / `complete_request` | Read, atomically claim, and report back on queued change requests |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | Record or list structured harness runs |
| Tool (app-only) | `glasspipe_app_read` / `glasspipe_app_mutate` | Whitelisted read/write bridge tools (`visibility: ["app"]`) used by the sandboxed viewer |

</details>

<details>
<summary><strong>Environment Variables &amp; Loopback HTTP/WS Endpoints</strong></summary>

<br />

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Shared loopback port for Web, REST, WebSocket, and MCP |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | Directory for maps, requests, runs, and setup receipts |
| `PIPELINE_WATCH` | `1` | Set to `0` to disable file and local session watching |
| `GLASSPIPE_DEV_ORIGINS` | *(empty)* | Explicit dev origin allowlist (e.g. `http://localhost:5173`; wildcards are rejected) |

Project routes take `?project_id=<encoded>` (such as `GET /api/boards`, `GET /api/search`, `GET /api/file`, `GET /api/diff`, `POST /api/requests`, and `WS /ws?project_id=<id>`). Full specification: [docs/CONTRACT.md](docs/CONTRACT.md).

</details>

---

<h2 id="development">Development</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # Local dev mode
npm run build:release              # Build server, web, cli, and single-file MCP App viewer
npm run test:mcp-app               # MCP Apps server/stdio (7) + guest bridge (31)
npm run test:tui-canvas            # 2D TUI layout and canvas engine (13)
npm run test:tui                   # TUI, PTY, SGR mouse, and live daemon tests (31)
npm run test:vscode                # VS Code / Cursor extension bridge and VSIX (83)
npm run test:plugins               # Codex, Claude Code, and Antigravity plugin checks
npm run test:v13                   # Daemon isolation, CLI, and setup suite (284)
npm run test:live-sync             # Live-sync hooks, setup, drift and doctor (80)
```

```text
glasspipe/
├── server/              # Background server (REST, WS, MCP, ui:// MCP Apps, code scanner)
├── cli/                 # CLI (`glasspipe`, `tui`, `setup`, `mcp` stdio proxy, 2D TUI)
├── web/                 # React/XYFlow UI (browser, IDE webview bridge, MCP App guest)
├── extensions/vscode/   # VS Code / Cursor sidebar extension (.vsix)
├── plugins/             # Plugin packages for Codex, Claude Code, and Antigravity
├── skills/glasspipe/    # SKILL.md instructions for connected agents
└── docs/                # PRODUCT_VISION.md, CONTRACT.md, and README assets
```

### Further Reading & License
- [Product Vision](docs/PRODUCT_VISION.md)
- [Interface Contract](docs/CONTRACT.md)
- [Agent Skill](skills/glasspipe/SKILL.md)
- [Live Sync Guide](docs/guides/live-sync.md)
- License: MIT
