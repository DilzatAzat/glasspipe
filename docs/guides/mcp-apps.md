# MCP Apps Inline Chat Guide (`ui://`)

**English** &nbsp;|&nbsp; [简体中文](zh/mcp-apps.md) &nbsp;|&nbsp; [← Back to README](../../README.md)

Glasspipe implements the **MCP Apps extension specification** (`io.modelcontextprotocol/ui`, protocol `2026-01-26`), allowing graphical AI clients (such as Claude Desktop, Cursor, and VS Code Chat) to render an interactive Glasspipe view directly inside a conversation message.

<p align="center">
  <img src="../assets/preview-claude-chat.png" alt="Glasspipe MCP Apps view embedded inside an AI chat conversation" width="100%" />
</p>

---

## 1. Prerequisites

1. Install the global `glasspipe` CLI (`npm run build:release` builds the self-contained single-file viewer `dist/mcp-app/viewer.html`).
2. Connect `glasspipe mcp` as a stdio MCP server in your AI client (see [Connect AI Clients](ai-clients.md)).
   - `glasspipe mcp` forwards `tools/*`, `prompts/*`, `resources/list`, `resources/read`, and client `extensions` capabilities to the local daemon automatically.

---

## 2. How to Open the Inline View in Chat

Ask your AI client in natural language:

- *"Show me the Glasspipe map for this project."*
- *"Open the system architecture view in Glasspipe."*
- *"Show the current agent run status in Glasspipe."*

Under the hood, the model calls:

```json
{
  "name": "show_glasspipe",
  "arguments": {
    "project_dir": "/absolute/path/to/your/repo",
    "view": "journey"
  }
}
```

Supported optional arguments:
- `project_dir` or `project_id`: Identifies the repository (strictly isolated; never guesses another project).
- `view`: `"journey"` (User Flows), `"architecture"` (System Architecture), or `"runs"` (Work).
- `board_id` / `node_id`: Jump straight to a specific sub-board or open a specific node's drawer on first paint.

---

## 3. Interactive Features Inside Chat

- **Instant first paint**: `show_glasspipe` embeds the initial snapshot in `_meta.glasspipe` (hidden from the LLM context window so it never bloats tokens), while returning a concise text summary for the model.
- **Full read-write interaction**: Click nodes, inspect code and `git diff`, search, submit change requests, approve/reopen reviews, and rescan—all routed through app-only MCP tools (`glasspipe_app_read` and `glasspipe_app_mutate`, hidden from LLM tool clutter via `visibility: ["app"]`).
- **Send to Chat (`ui/message`)**: Inside the node inspector drawer, click **Send to Chat** (`发回对话`) to post the selected node, error message, or queued change instruction straight back into the active conversation.
- **Dark & light theme sync**: Automatically follows `hostContext.theme` and whitelisted host CSS variables, and reports height changes via `ResizeObserver` (clamped between `360px` and `900px`).
- **Open in Browser (`ui/open-link`)**: Safely asks the host to open the verified loopback URL (`http://127.0.0.1:<port>/?project=<id>`) if you want a full-screen window.

---

## 4. Graceful Degradation & Security

- **Text-only clients (Claude Code, Codex CLI)**: Calling `show_glasspipe` still works cleanly—it returns a short readable summary (project name, board count, pending review count, active run count) plus the local URL without failing.
- **Strict iframe sandbox**: `ui://glasspipe/viewer` is served as `text/html;profile=mcp-app` with CSP `connectDomains: []` and `resourceDomains: []`. All CSS, JS, and SVG assets are inlined into a single file; the iframe never calls `fetch`, `WebSocket`, or `history.pushState`.
- **Same file sandbox as HTTP**: `glasspipe_app_read` blocks `..`, escaping symlinks, `.env*`, `.pem`, and `.key` files (`403 ACCESS_DENIED`). `glasspipe_app_mutate` enforces a `64 KB` body cap, `demo` read-only protection, revision conflict checks (`409`), and never auto-retries uncertain writes.
