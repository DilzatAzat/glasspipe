<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.svg">
  <img alt="Glasspipe — Turn black-box codebases and AI agents into transparent glass pipes" src="docs/assets/hero-light.svg" width="100%">
</picture>

<br />

**English** &nbsp;|&nbsp; [简体中文](README_zh.md)

<br />

[![Release](https://img.shields.io/badge/Release-V1.4-2056C9?style=flat-square)](docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](cli/package.json)
[![Protocol](https://img.shields.io/badge/Protocol-MCP_%2B_MCP_Apps_(ui%3A%2F%2F)-7145B4?style=flat-square)](docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![Repo Pollution](https://img.shields.io/badge/Target_Repo_Pollution-Zero-087254?style=flat-square)](#why-glasspipe)
[![Zero LLM Lock-in](https://img.shields.io/badge/LLM_API_Key-Not_Required-16283C?style=flat-square)](#why-glasspipe)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#live-preview">Live Preview</a> ·
  <a href="#why-glasspipe">Why Glasspipe</a> ·
  <a href="#zero-browser-native-surfaces">Zero-Browser Surfaces</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#connect-your-ai">Connect Your AI</a> ·
  <a href="#four-daily-workflows">Daily Workflows</a> ·
  <a href="#mcp--api-reference">MCP &amp; API</a>
</p>

</div>

---

**Glasspipe** is a local-first, code-anchored visual companion that turns **unfamiliar codebases** and **black-box AI agents** into transparent glass pipes — embedded directly where you already work (**Terminal 2D TUI**, **VS Code / Cursor Sidebar**, and **MCP Apps `ui://` inside AI Chat**), with zero standalone browser required.

- **Understand any repo in 3 minutes**: Trace every user action from entry point to every success & error branch, inspect behind-the-scenes white-box steps, and jump straight to verified source lines.
- **Blueprint before coding**: Sketch `planned` modules and branch flows visually with your AI, refine them together, then let cards turn live as code lands.
- **Point-and-click AI edits & `git diff` review**: Click any branch or error case, write what should change, let Claude Code / Codex / Cursor claim & execute it, and review the exact unified `git diff` on the map.
- **See what your AI is actually doing**: Automatically aggregates local Claude Code / Codex sessions and custom Harness runs into clean macro phases and touched business modules — never a raw shell log dump.

---

<h2 id="live-preview">Live Preview</h2>

### 1. Terminal 2D Box-and-Arrow TUI (`glasspipe tui` · Ghostty / tmux)
Full-width 2D canvas right inside your terminal pane with SGR mouse clicks, wheel scrolling, spatial arrow navigation, and centered overlays for source, `git diff`, requests, and search — zero browser window needed.

<p align="center">
  <img src="docs/assets/preview-tui.png" alt="Glasspipe Terminal 2D TUI showing live system architecture in tmux" width="100%" />
</p>

### 2. Three Connected White-Box Views (IDE Sidebar · MCP Apps · Web)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>User Journey &amp; Error Branches</strong><br />
      <sub>Start from real user actions, expand progressive branch trees, inspect state-machine badges (return / inline / silent) and exact error messages tied to code lines.</sub>
      <br /><br />
      <img src="docs/assets/preview-journey.png" alt="Glasspipe User Journey progressive branch tree with error branches and guard edge" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>System Architecture Map</strong><br />
      <sub>Left-to-right orthogonal architecture map across layers with crisp verb connectors, drill-down <code>+N</code> sub-flows, blueprint cards, and live AI edit indicators.</sub>
      <br /><br />
      <img src="docs/assets/preview-arch.png" alt="Glasspipe System Architecture left-to-right orthogonal map" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>Macro Work White-Box (Live Agent &amp; Harness Transparency)</strong><br />
      <sub>Raw CLI and tool calls are automatically aggregated into human-readable macro phases (<code>Explore → Implement → Verify</code>), conclusion headlines, and clickable business modules for direct module-level intervention. Raw spans stay collapsed by default.</sub>
      <br /><br />
      <img src="docs/assets/preview-work.png" alt="Glasspipe Macro Work White-Box showing macro phases and touched modules" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="why-glasspipe">Why Glasspipe?</h2>

| Without Glasspipe (Black Box) | With Glasspipe (Transparent Pipe) |
|---|---|
| Static docs & hand-drawn diagrams rot the week they are written | Every card links to real files, symbols, and error literals — Glasspipe detects drift automatically |
| Onboarding means grepping dozens of files to guess how features & errors connect | Open **User Journey** or paste any user-facing error into `⌘K` / `/` to jump straight to the branch & source line |
| AI coding agents scroll 500 lines of opaque terminal logs | **Macro Work White-Box** rolls activity into clear phases + touched modules, letting you intervene on any module |
| Reviewing AI edits means guessing which user flows were impacted | Modified branches light up on the map with unified `git diff` + one-click **Approve** or **Request changes** |
| Diagram tools pollute repositories or force extra LLM API keys | **Zero repo pollution** (state stays in `~/.glasspipe/`), **zero extra LLM keys** (works through your existing AI via MCP) |

### Hard Architectural Guarantees
1. **Zero Target Repository Pollution**: Glasspipe never writes `.pipeline/` or generated files into observed repositories. All per-project state lives isolated under `~/.glasspipe/projects/<project_id>/`.
2. **Local-First & Security Sandboxed**: Single-port loopback daemon (`127.0.0.1`), read-only source & `git diff` sandbox blocking `..`, escaping symlinks, `.env*`, `.pem`, `.key`, and secret redaction on all runtime telemetry.
3. **Zero LLM Lock-in**: No server-side API keys required. Static code landmarks + freshness verification pair directly with whichever AI client you already use over standard MCP.
4. **Zero Standalone Browser Dependency**: Lives natively inside your terminal, IDE sidebar, or AI chat window (with the local web page always available as an optional view).

---

<h2 id="zero-browser-native-surfaces">Zero-Browser Native Surfaces</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/surfaces-light.svg">
  <img alt="Glasspipe Architecture: 1 Local Daemon and 3 Zero-Browser Embedded Surfaces" src="docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| Surface | Best For | Key Capabilities | Entry Point |
|---|---|---|---|
| **Terminal 2D TUI** | Ghostty / tmux / CLI-first engineers (Claude Code, Codex CLI) | Full-width 2D box-and-arrow canvas, SGR mouse click/wheel, `d` detail/trace, `v` source, `g` unified `git diff`, `r` submit request, `a`/`x` approve/reopen, `/` search | `glasspipe tui` |
| **IDE Full-Loop Sidebar** | VS Code (`^1.85`) & Cursor | Multi-root workspace selector, jump-to-source line in editor, full read-write loop (submit requests, intervene on modules, review & approve `git diff`, rescan) | `extensions/vscode/glasspipe-1.3.0.vsix` |
| **AI Chat Native App (`ui://`)** | MCP Apps hosts (Claude Desktop, Cursor, VS Code Chat) | Official `io.modelcontextprotocol/ui` (`2026-01-26`), zero-external-link single-file HTML (`text/html;profile=mcp-app`), dark/light theme sync, **Send to Chat** (`ui/message`) | MCP tool `show_glasspipe` |
| **Open Plugin Packages** | Self-serve AI client ecosystems (no vendor approval needed) | Unified `SKILL.md` + `glasspipe mcp` stdio config for Codex, Claude Code, and Antigravity | `.agents/plugins/` · `.claude-plugin/` · `plugins/` |
| **Local Web App** *(optional)* | Full-screen review or multi-tab project comparison | Multi-tab URL isolation (`/?project=<id>`), `⌘K` global search, full canvas & replay | `glasspipe` |

---

<h2 id="quick-start">Quick Start</h2>

**Prerequisites**: Node.js `20.19+` (or `22.12+`) and Git.

### 1. Build & Install the Global CLI
```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

### 2. Launch in Your Project
```bash
cd /path/to/your/project

glasspipe tui                      # Open live 2D TUI right inside your terminal
glasspipe tui --once               # Print one clean static snapshot frame (great for scripts)
glasspipe                          # Optional: open in browser at http://127.0.0.1:3100/?project=<id>
glasspipe status                   # Inspect daemon status without spawning
glasspipe stop                     # Gracefully stop the shared local daemon
```

> **Tip — tmux 4-Pane AI Workflow**: Put `glasspipe tui` in the bottom-left pane (e.g. 45% × 35%) alongside your CLI agents on the right (55% × 50% each). Press `Ctrl-b z` anytime to zoom the 2D map full-screen and snap back instantly.

---

<h2 id="connect-your-ai">Connect Your AI</h2>

### Option A — One-Command Safe Setup (`glasspipe setup`)
Detects installed clients and updates **user-level** configs only (never writes to your repositories, preserves comments/formatting, skips identical entries, flags conflicts without overwriting, and supports full `--undo`).

```bash
glasspipe setup --dry-run                       # Preview detected clients & planned changes
glasspipe setup                                 # Install user-level MCP + Skill interactively
glasspipe setup --client codex,claude,cursor,agy
glasspipe setup --undo /path/to/receipt.json    # Safely revert unchanged setup writes
```

| AI Client | User-Level MCP Config | Skill Directory |
|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` |
| **Claude Desktop / Other MCP Apps Hosts** | Add stdio command `glasspipe` with args `["mcp"]` | Supports `show_glasspipe` + `ui://glasspipe/viewer` |

### Option B — Open AI Client Plugin Packages
*(Use either `glasspipe setup` **or** a plugin package per client to avoid duplicate registrations.)*

- **Codex**:
  ```bash
  codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
  codex plugin add glasspipe@glasspipe-tools
  ```
- **Claude Code**:
  ```bash
  claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
  claude plugin install glasspipe@glasspipe-tools
  ```
- **Antigravity**: Install from `plugins/antigravity/glasspipe/` (validated via `agy plugin validate --strict ./plugins/antigravity/glasspipe`).

### Option C — VS Code / Cursor Extension (`.vsix`)
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Or in Cursor: cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="four-daily-workflows">Four Daily Workflows</h2>

### ① Understand an Unfamiliar Codebase in 3 Minutes
Say to your connected AI:
> *"Map this project's architecture and core user flows in Glasspipe."*

Glasspipe feeds your AI high-signal entry points and error literals via `get_cold_start_context`, builds both **User Journey** and **System Architecture** with verified code links and behind-the-scenes traces, and self-checks with `check_drift`. In MCP Apps hosts, simply say:
> *"Show me the Glasspipe map for this project."* → invokes `show_glasspipe` inline!

### ② Blueprint a New Feature Before Writing Code
> *"Let's use Glasspipe to sketch the blueprint and branch flows for [Feature X] first — don't write code yet."*

Your AI creates dashed `planned` modules and error/branch trees. Review and refine visually first; as each piece gets implemented and linked to real files, the card automatically turns live.

### ③ Point-and-Click AI Edits & `git diff` Review
1. Select any module, step, or single error message in the **TUI (`r`)**, **IDE Sidebar**, **MCP App**, or **Web**.
2. Describe the exact change you want and click **Mark for AI** (or **Send to Chat** in MCP Apps).
3. Tell any connected AI *"Handle the change I marked in Glasspipe"* (or invoke `/glasspipe:glasspipe_next`).
4. The AI claims the request atomically (`REQ-01`), edits only the requested scope, updates the map, and reports back. Review the unified `git diff` right on the card and click **Approve** (`a`) or **Request Changes** (`x`).

### ④ Watch AI Agents & Custom Harnesses in Real Time (Macro Work White-Box)
- **Local Claude Code & Codex CLI**: Zero configuration — Glasspipe automatically rolls local tool activity into macro work phases (`Explore → Implement → Verify`) and affected modules.
- **Custom E2E / CI / Agent Harnesses**: Report structured runs via MCP (`start_run` → `record_span` → `finish_run`) or loopback HTTP:

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"Import Flow Regression"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"Verify 404 handling","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="mcp--api-reference">MCP &amp; API Reference</h2>

<details>
<summary><strong>MCP Resources, Prompts &amp; Tools (click to expand)</strong></summary>

<br />

| Kind | Name | Purpose |
|---|---|---|
| **UI Resource** | `ui://glasspipe/viewer` | Self-contained MCP Apps interactive viewer (`text/html;profile=mcp-app`, zero external network calls) |
| **Prompt** | `map_project` | Guide an AI to map an existing repository (both User Journey & System Architecture) |
| **Prompt** | `design_blueprint` | Guide an AI to sketch `planned` blueprint maps before coding |
| **Prompt** | `glasspipe_next` | Claim, implement, sync, and report back on the next queued map request |
| **Tool (UI)** | `show_glasspipe` | Render the inline MCP App viewer (`_meta.ui.resourceUri`) with compact text fallback for CLI clients |
| **Tool** | `resolve_project` | Register/resolve an absolute workspace directory into an isolated `project_id` and loopback URL |
| **Tool** | `get_cold_start_context` | Return repo packages, entry points, error literals, and unmapped hot files in 1 call |
| **Tool** | `sync_pipeline` / `upsert_nodes` | Replace or incrementally merge boards, nodes, edges, state effects, and white-box traces |
| **Tool** | `check_drift` / `get_pipeline_context` | Verify code freshness across all cards or inspect full board/node context |
| **Tool** | `list_requests` / `claim_request` / `complete_request` | Cross-client AI request queue with atomic claiming and revision safety |
| **Tool** | `start_run` / `record_span` / `finish_run` / `list_runs` | Report or inspect structured Harness runtime executions |
| **Tool (App-only)** | `glasspipe_app_read` / `glasspipe_app_mutate` | Whitelisted sandboxed bridge tools (`visibility: ["app"]`) used by `ui://glasspipe/viewer` |

</details>

<details>
<summary><strong>Environment Variables &amp; Loopback Endpoints (click to expand)</strong></summary>

<br />

| Variable | Default | Description |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Shared loopback port for Web, REST, WebSocket, and MCP |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | Isolated state directory (maps, requests, runs, setup receipts) |
| `PIPELINE_WATCH` | `1` | Set to `0` to disable file & local session watching |
| `GLASSPIPE_DEV_ORIGINS` | *(empty)* | Explicit dev origin allowlist (e.g. `http://localhost:5173`; wildcards rejected) |

All daemon project APIs take an explicit `?project_id=<encoded>` (e.g. `GET /api/boards`, `GET /api/search`, `GET /api/file`, `GET /api/diff`, `POST /api/requests`, `WS /ws?project_id=<id>`). Full wire specification: [docs/CONTRACT.md](docs/CONTRACT.md).

</details>

---

## Development & Verification

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project       # Local dev server
npm run build:release                  # Build server + web + cli + single-file MCP App viewer
npm run test:mcp-app                   # MCP Apps server/stdio (7/7) + guest bridge (31/31)
npm run test:tui-canvas                # 2D TUI box-and-arrow canvas engine (11/11)
npm run test:tui                       # Full TUI + PTY + SGR mouse + live daemon (30/30)
npm run test:vscode                    # IDE extension bridge, pathGuard & VSIX (83/83)
npm run test:plugins                   # Codex / Claude Code / Antigravity plugin validators
npm run test:v13                       # Full daemon isolation, CLI & setup suite (284/284)
```

### Repository Layout
```text
glasspipe/
├── server/              # Single-port loopback daemon (REST, WS, MCP, ui:// MCP Apps, scanner, freshness)
├── cli/                 # Global CLI (`glasspipe`, `tui`, `setup`, `mcp` stdio proxy, 2D TUI engine)
├── web/                 # React/XYFlow UI (Browser, IDE webview bridge, MCP Apps postMessage guest)
├── extensions/vscode/   # Universal VS Code & Cursor .vsix sidebar extension
├── plugins/             # Committed open plugin packages (Codex, Claude Code, Antigravity)
├── skills/glasspipe/    # Single-source-of-truth SKILL.md workflow guide
└── docs/                # PRODUCT_VISION.md, CONTRACT.md, and README visual assets
```

## Documentation
- **[Product Vision & Roadmap](docs/PRODUCT_VISION.md)** — Core philosophy, 3 white-box pillars, and long-term direction.
- **[Interface Contract](docs/CONTRACT.md)** — Complete wire contract for V1.0 through V1.4 (REST, WS, MCP, TUI, IDE Bridge, MCP Apps `ui://`).
- **[Agent Workflow Skill](skills/glasspipe/SKILL.md)** — How connected AI agents map codebases, draw blueprints, and claim requests.

---

<div align="center">
  <sub>Built to make software &amp; AI agents crystal clear — wherever you work.</sub>
</div>
