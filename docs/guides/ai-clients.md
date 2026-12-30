# Connecting AI Clients (`glasspipe setup` & Plugins)

**English** &nbsp;|&nbsp; [简体中文](zh/ai-clients.md) &nbsp;|&nbsp; [← Back to README](../../README.md)

Glasspipe works with **Codex CLI**, **Claude Code**, **Cursor**, **Antigravity**, and **Claude Desktop** (plus any MCP-compatible client). Choose **either** `glasspipe setup` **or** a plugin package per client so the `glasspipe` MCP server is not registered twice.

---

## 1. Option A: One-Command Safe Setup (`glasspipe setup`)

Quit the target AI clients before editing their config files, then preview the plan first:

```bash
glasspipe setup --dry-run                       # Inspect detected clients & planned edits
```

Then run **one** of these:

```bash
glasspipe setup                                 # MCP + Skill + live-sync hooks (default)
glasspipe setup --no-hooks                      # or: MCP + Skill only
```

Add `--client codex,claude,cursor,agy` to either command to pick clients. `--no-hooks` does not remove hooks that an earlier setup installed; undo that setup's receipt instead. Without a terminal, setup only previews; add `--yes` to apply.

Safety guarantees:
- Writes **user-level** config only—never touches your repositories.
- Preserves JSONC and TOML comments/formatting.
- Skips identical entries (idempotent on repeated runs).
- Flags existing custom/conflicting `glasspipe` entries instead of overwriting them (even with `--yes`).
- Records a transaction receipt under `~/.glasspipe/setup/<tx>/receipt.json`. To revert unchanged writes:
  ```bash
  glasspipe setup --undo /absolute/path/to/receipt.json
  ```

By default setup also installs the live-sync hooks for Codex CLI, Claude Code and Antigravity (Cursor: MCP + Skill only, `Hooks n/a`). The `Stop` hook has the AI check the code and update drifted cards before a turn ends, the first time it sees new drift. The prompt hook attaches the first five open map requests (`REQ-xx`) to your next message as reference; the AI claims one only when you ask for it. Codex asks you to review new hooks on its first start: approve the glasspipe hooks, or they do not run. Upgrading from an older Glasspipe with a different Skill reports `conflict` and writes nothing; see [Upgrading](live-sync.md#upgrading-from-an-older-glasspipe). Full guide: **[Live Sync](live-sync.md)**. `--undo` removes Glasspipe's hook entries too, and leaves every other hook in the file unchanged.

### User-Level Files Managed by `glasspipe setup`

| Client | MCP Config Path | Skill Directory | Live-Sync Hooks |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/SKILL.md` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/SKILL.md` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/SKILL.md` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/SKILL.md` | `~/.gemini/config/hooks.json` |

---

## 2. Option B: Open Plugin Packages

This repository includes committed plugin manifests and marketplace catalogs built from `skills/glasspipe/SKILL.md`. Plugins invoke your local `glasspipe mcp` command over stdio—no background downloads, no hooks, no repo writes.

### Codex CLI
```bash
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools
```
*(Or point at your local clone: `codex plugin marketplace add /path/to/glasspipe`.)*

### Claude Code
```bash
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

### Antigravity
Install directly from `plugins/antigravity/glasspipe/`. You can validate the package locally with:
```bash
agy plugin validate --strict ./plugins/antigravity/glasspipe
```

---

## 3. Manual Stdio / HTTP Configuration (Claude Desktop & Others)

For **Claude Desktop** or any client that takes a JSON MCP config:

```json
{
  "mcpServers": {
    "glasspipe": {
      "command": "glasspipe",
      "args": ["mcp"]
    }
  }
}
```

- If the client cannot find `glasspipe` on `PATH`, replace `"glasspipe"` with the full path from `which glasspipe`.
- To target a custom daemon port, pass `["mcp", "--port", "3200"]` or set `"env": { "GLASSPIPE_PORT": "3200" }`.
- For Streamable HTTP clients talking directly to a running daemon, use `http://127.0.0.1:3100/mcp` (or pin a single project with `http://127.0.0.1:3100/mcp?project_id=<encoded>`).

---

## 4. Verify the Connection

1. Restart your AI client.
2. Check that `resolve_project`, `get_cold_start_context`, and `show_glasspipe` appear in the client's MCP tool list.
3. Ask the AI: *"Use Glasspipe to resolve this workspace directory."* It should return your `project_id` and project URL.
4. Run `glasspipe doctor` in the project. Each client should read `MCP ok · Skill ok · Hooks ok` (Cursor has no hooks, so `Hooks n/a`). That only proves the config is in place: live sync also needs the service running (first line `running`), a map for this project (at least one board) and a connected client (`MCP 会话` above `0`). Open the map with `glasspipe tui`, draw it if needed, then run `doctor` again. `glasspipe drift` lists cards that no longer match the code.
