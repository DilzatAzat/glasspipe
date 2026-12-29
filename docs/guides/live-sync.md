# Live Sync: Code and Map Stay in Step

[简体中文](zh/live-sync.md)

After setup, Glasspipe keeps the map and the code in sync in both directions. Nothing needs to be triggered by hand:

- **Code changes → the map updates.** When your AI client finishes a turn that left cards out of date, Glasspipe's `Stop` hook asks the same AI to run `check_drift` and patch the affected cards before it hands control back.
- **You mark the map → the AI picks it up.** When you queue a change on a card (`REQ-01`), the prompt hook adds it to your next message, so the AI claims and handles it without you copying anything.

Everything runs through the AI client you already use, over MCP. Glasspipe adds no LLM API key and writes nothing into your repository.

---

## 1. Three-Step Setup

### Step 1 — Install the CLI

Requires Node.js `20.19+` (or `22.12+`) and Git.

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

### Step 2 — `glasspipe setup`, then restart your AI client

```bash
glasspipe setup --dry-run   # optional: list every file it would touch
glasspipe setup             # MCP server + Skill + live-sync hooks
```

By default `setup` installs three things for each detected client: the `glasspipe` MCP server, the Glasspipe Skill, and the live-sync hooks. It only edits user-level files, keeps every hook that is already there, and prints a receipt for `--undo`.

| Client | Hook file | Events |
|---|---|---|
| **Claude Code** | `~/.claude/settings.json` | `Stop` + `UserPromptSubmit` |
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/hooks.json` | `Stop` + `UserPromptSubmit` |
| **Antigravity** | `~/.gemini/config/hooks.json` (`"glasspipe"` entry) | `Stop` + `PreInvocation` |
| **Cursor** | — | MCP + Skill only |

Restart the client so it loads the new MCP server and hooks.

### Step 3 — `glasspipe doctor`, then open the map

```bash
cd /path/to/your/project
glasspipe doctor    # daemon, per-client mcp / skill / hooks, this project's map
glasspipe tui       # or the IDE sidebar, or "show the Glasspipe map" in chat
```

`doctor` prints one line per check and a next step for anything missing. When every client shows `mcp ok · skill ok · hooks ok`, live sync is on. If the project has no map yet, ask your AI: *"Map this project's architecture and core user flows in Glasspipe."*

---

## 2. Code Changes → Map Updates

1. You ask the AI for a code change, as usual.
2. When the turn ends, the `Stop` hook asks Glasspipe which cards no longer match the code:
   - **Source missing** (`源码缺失`): a file or symbol that a card points at is gone.
   - **Source changed** (`源码已变`): the linked code has uncommitted edits, or changed after the card's recorded commit.
3. If any card drifted, the hook keeps the turn open with a short message naming the project, the counts and the top five cards with their reasons. The AI calls `check_drift`, then `upsert_nodes`, `remove_node_ids` or `delete_board` (for a retired feature), and finishes.
4. The hook remembers what it reported. It stays quiet on later turns until the code changes again, so plain Q&A turns are never interrupted.

Every surface shows drift live: on the cards (`!缺失` / `△变动` in the TUI, `源码缺失` / `源码已变` badges on the web), in a summary at the top (`⚠ 2 源码缺失 · 3 源码已变`) and with the exact reason in the detail panel. Click the summary in the IDE sidebar or browser to jump to the first drifted card, or copy the sync prompt:

> 用 Glasspipe check_drift 并把看板同步到最新源码

Planned cards (`规划中`) and cards without linked code never count as drift. The read-only demo never shows it.

## 3. Mark the Map → the AI Fixes It

1. Select a card or one error message on it, press **提要求** (`r` in the TUI), and describe the change.
2. Send your next message to the AI, about anything. The prompt hook adds up to five open requests to it (`REQ-01 · 模块「登录」（只改这条 E400 提示）：…`) and tells the AI to call `claim_request` for them.
3. The AI changes that scope, updates the cards and reports back with `complete_request`. The card turns to **待确认** (pending review).
4. Review the `git diff` on the card, then **确认通过** (`a`) or **还要再改** (`x`).

The same open requests are added once per session. They are added again when the queue changes, or when your message mentions Glasspipe, the map or a `REQ-xx` id.

---

## 4. Troubleshooting

| Symptom | Check | Fix |
|---|---|---|
| Cards show drift but the AI never syncs | `glasspipe doctor` → `hooks` for that client | `glasspipe setup`, then restart the client |
| `hooks conflict` | Another Glasspipe hook with a different command already exists | Remove the old entry by hand, or `--undo` the older receipt, then run `setup` again |
| You want MCP and Skill only, no hooks | — | `glasspipe setup --no-hooks` |
| You want to remove everything setup added | The receipt path printed by `setup` | `glasspipe setup --undo /path/to/receipt.json` |
| Not sure what is out of date | `glasspipe drift` (exit `0` clean, `1` drifted, `3` not mapped or service stopped) | Ask the AI to sync, or `glasspipe drift --json` for scripts |
| Requests are not picked up | `glasspipe doctor` → `open_requests` | Make sure the request is still `open`; mention `REQ-xx` in your message to add it again |

The hooks never block a client. If the service is stopped, the folder is not mapped, or anything goes wrong, they return immediately without output. `--undo` only removes Glasspipe's own entries; other hooks in the same file are left byte-for-byte unchanged.
