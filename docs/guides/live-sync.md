# Live Sync: Code and Map Stay in Step

[简体中文](zh/live-sync.md)

After setup, Glasspipe connects the map and the code in both directions through hooks in your AI client:

- **Code changes → the map updates.** When your AI client finishes a turn and Glasspipe sees new drift, its `Stop` hook asks the same AI to run `check_drift` and patch the affected cards before it hands control back. The AI only checks the code and updates the map; it never changes application code because of this message.
- **You mark the map → the AI sees it.** When you queue a change on a card (`REQ-01`), the prompt hook attaches it to your next message as reference. The AI still does what you ask in that message, and claims a request only when you clearly ask for it.

Hooks are supported in **Codex CLI, Claude Code and Antigravity**. Cursor gets MCP and the Skill only (`Hooks n/a`). Everything runs through the AI client you already use, over MCP. Glasspipe adds no LLM API key and writes nothing into your repository.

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

By default `setup` installs, for each detected client, the `glasspipe` MCP server and the Glasspipe Skill, plus the live-sync hooks for the three clients that support them. It only edits user-level files, keeps every hook that is already there, and prints a receipt for `--undo`. Without a terminal (for example in a script) it only previews; add `--yes` to apply.

| Client | Hook file | Events |
|---|---|---|
| **Claude Code** | `~/.claude/settings.json` | `Stop` + `UserPromptSubmit` |
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/hooks.json` | `Stop` + `UserPromptSubmit` |
| **Antigravity** | `~/.gemini/config/hooks.json` (`"glasspipe"` entry) | `Stop` + `PreInvocation` |
| **Cursor** | — | MCP + Skill only (`Hooks n/a`) |

Restart the client so it loads the new MCP server and hooks. **Codex:** on its first start Codex asks you to review new hooks. Approve the glasspipe `Stop` and `UserPromptSubmit` hooks; until you do, they do not run.

Glasspipe plugins and manual `glasspipe mcp` (stdio) setups do not install hooks. Run `glasspipe setup` for live sync.

Pick one of these, not both in a row:

| You want | Command |
|---|---|
| MCP + Skill + hooks (default) | `glasspipe setup` |
| MCP + Skill only | `glasspipe setup --no-hooks` |

`--no-hooks` only skips installing hooks. It does not remove hooks that are already installed; to remove them, undo the receipt of the setup that added them (see Troubleshooting).

#### Upgrading from an older Glasspipe

An older install may have a different Skill file. `setup` then reports `Skill conflict` and writes nothing for that client, hooks included. This protects your edits:

1. Run `glasspipe setup --dry-run` and read which files conflict.
2. If you never edited the installed files, undo the old install with its receipt (`glasspipe setup --undo /absolute/path/to/receipt.json`), then run `glasspipe setup` again.
3. If you customised them, back them up first, compare them with the new version, and merge by hand.

### Step 3 — `glasspipe doctor`, then open the map

```bash
cd /path/to/your/project
glasspipe doctor    # service, per-client mcp / skill / hooks, this project's map
glasspipe tui       # or the IDE sidebar, or "show the Glasspipe map" in chat
```

`doctor` prints one line for the service, one per client (`MCP ok · Skill ok · Hooks ok`), one for this project and a next step for anything missing. `Hooks ok` means the hook config is in place. Live sync works once three more things are true, so check them too:

1. **The service runs**: the first line shows `running`, not `stopped`. `glasspipe tui` or `glasspipe` in the project starts it; `doctor` never starts it.
2. **The project has a map**: the project line shows a project ID and at least one board. If not, ask your AI: *"Map this project's architecture and core user flows in Glasspipe."*
3. **The client is connected**: `MCP 会话` is above `0` while your AI client is open.

Run `glasspipe doctor` again after that. The project line shows `待办 N`, the number of open requests. In `glasspipe doctor --json` the same number is `project.open_requests`; it is a count, not a list. Ask the AI to call `list_requests` to see the requests themselves.

---

## 2. Code Changes → Map Updates

1. You ask the AI for a code change, as usual.
2. When the turn ends, the `Stop` hook asks Glasspipe which cards no longer match the code:
   - **Source missing** (`源码缺失`): a file or symbol that a card points at is gone.
   - **Source changed** (`源码已变`): the linked code has uncommitted edits, changed after the card's recorded commit, or that commit cannot be read.
3. The first time the hook sees a new drift signature, it keeps the turn open with a short message naming the project, the counts and the top five cards with their reasons. The signature combines the HEAD commit, the uncommitted paths and the drifted cards. The AI calls `check_drift` and patches cards with `upsert_nodes`, removes cards with the `remove_node_ids` parameter of `upsert_nodes`, or deletes a retired feature's board with `delete_board`, then finishes. It does not change application code because of this message.
4. The same signature is reported only once. Editing the same file again does not change it, so the hook stays quiet. A new commit, a newly changed path or a different set of drifted cards does change it, and then the hook asks once more, even on a plain Q&A turn.

A card can stay `源码已变` after the AI updates it, for example while the change is still uncommitted. That is expected. To check by hand, run `glasspipe drift`, or ask the AI to run `check_drift`.

Every surface shows drift live: on the cards (`!缺失` / `△变动` in the TUI, `源码缺失` / `源码已变` badges on the web), in a summary at the top (`⚠ 2 源码缺失 · 3 源码已变`) and with the exact reason in the detail panel. Click the summary in the IDE sidebar or browser to jump to the first drifted card, or copy the sync prompt. The copied text starts with the sentence below and adds the current project name and `project_id`, so a chat open in another workspace can tell it is about a different project:

> 用 Glasspipe check_drift 并把看板同步到最新源码

If the chat or the clipboard refuses the text, the bar says so and shows the full prompt to copy by hand. Planned cards (`规划中`) and cards without linked code never count as drift. The read-only demo never shows it.

## 3. Mark the Map → the AI Sees It

1. Select a card or one error message on it, press **提要求** (`r` in the TUI), describe the change, then press **标记给 AI** to put it in the queue.
2. Send your next message to the AI. The prompt hook attaches the first five open requests to it (`REQ-01 · 模块「登录」（只改这条 E400 提示）：…`), introduced as reference that does not change the current task.
3. The AI handles your message as usual. It claims a request with `claim_request` only when you clearly ask for it, for example *"处理 REQ-01"*. A question such as *"这张看板怎么读？"* stays a question: no request is claimed and no code is changed. If it is unclear which request you mean, the AI asks first.
4. Once claimed, the AI changes that scope, updates the cards and reports back with `complete_request`. The card turns to **待确认** (pending review).
5. Review the `git diff` on the card, then **确认通过** (`a`) or **还要再改** (`x`).

The same open requests are attached once per session. They are attached again when the queue changes, or when your message mentions Glasspipe, the map or a `REQ-xx` id. Only the first five are attached, and naming an ID does not add that request to them. With more than five open, ask the AI to find the one you mean with `list_requests` and claim it by ID.

---

## 4. Troubleshooting

| Symptom | Check | Fix |
|---|---|---|
| Cards show drift but the AI never syncs | `glasspipe doctor`: the service line and that client's `Hooks` | Start the service (`glasspipe tui`), run `glasspipe setup` if hooks are missing, restart the client. In Codex, approve the glasspipe hooks when it asks |
| `Hooks conflict` | Another Glasspipe hook with a different command already exists | Remove the old entry by hand, or `--undo` the older receipt, then run `setup` again |
| `Skill conflict` after upgrading | `glasspipe setup --dry-run` | See *Upgrading from an older Glasspipe* above |
| You want to remove everything setup added | The receipt path printed by `setup` | `glasspipe setup --undo /path/to/receipt.json` |
| Not sure what is out of date | `glasspipe drift` (exit `0` clean, `1` drifted, `3` not mapped or service stopped) | Ask the AI to sync, or `glasspipe drift --json` for scripts |
| A request is not picked up | `glasspipe doctor` (`待办 N`) | Make sure it is still `open`, then ask for it by ID, e.g. *"处理 REQ-07"*. With more than five open, the AI finds it with `list_requests` |

The hooks never block a client. If the service is stopped, the folder is not mapped, or anything goes wrong, they print `{}` and exit `0`, so the turn goes on as usual. With the service stopped the `Stop` hook lets the turn end, while the prompt hook still reads the local request queue. `--undo` only removes Glasspipe's own entries; other hooks in the same file are left byte-for-byte unchanged.
