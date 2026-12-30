# Terminal 2D TUI Guide (`glasspipe tui`)

**English** &nbsp;|&nbsp; [简体中文](zh/terminal-tui.md) &nbsp;|&nbsp; [← Back to README](../../README.md)

`glasspipe tui` renders Glasspipe's architecture map, user flow trees, and live agent work phases directly inside your terminal—no browser window required. It reuses the same local background server as the IDE sidebar and MCP tools, and exiting never stops that shared server.

<p align="center">
  <img src="../assets/preview-tui.png" alt="Glasspipe 2D TUI running in tmux" width="100%" />
</p>

---

## 1. Launch Commands

Run inside any repository (or pass a directory path):

```bash
cd /path/to/your/project
glasspipe tui                          # Interactive 2D canvas (auto-picks default view)
glasspipe tui --view arch              # Open directly on System Architecture (work | journey | arch | git)
glasspipe tui --port 3101              # Connect to a daemon running on a specific port
glasspipe tui /path/to/repo --once     # Render one static frame to stdout and exit (good for scripts/non-TTY)
glasspipe tui --once --width 140 --height 18
```

When `--view` is omitted, `glasspipe tui` opens **Work** if the project has recent runs, otherwise **User Flows** (or **Architecture** if only an architecture board exists). `--view git` (tab `4`) opens the Git workbench with its changes, branches and log.

The top tabs always read `[1 工作白盒] [2 用户全流程] [3 系统架构] [4 Git ⎇ main …]` from left to right. In a narrow terminal the branch badge goes first (`Git ⎇ …` → `Git` → `[4]`), then the map tabs shorten to `工作` / `流程` / `架构` and finally to their numbers.

### Git workbench (`4`)

Like Lazygit, the workbench shows everything at once in rounded boxes:

```text
╭─[1]─状态───────────────────╮╭─[0]─未暂存改动─────────────────────────────────╮
│● 演示项目 → main ↑1 ✎2 ●1  ││M src/api.ts · 未暂存的改动                     │
╰────────────────────────────╯│模块：接口层                                    │
╭─[2]─文件 · 变更────────────╮│+2  −1                                          │
│── ◆ 接口层 (1)             ││src/api.ts ─────────────────────────────────────│
│[ ] M src/api.ts       +2 -2││@@ -1,4 +1,5 @@ import (                        │
│── ◆ 代码感知 (1)           ││ func main() {                                  │
│[●] M src/scan.ts     +12 -3││-  http.HandleFunc("/", handleIndex)            │
│── ◆ 其他文件 (1)           ││+  http.HandleFunc("/", logged(handleIndex))    │
│[ ] ? notes.md              ││   log.Fatal(listen())                          │
│                            ││+// 中文注释：记录请求                          │
│                            ││ }                                              │
│                            ││                                                │
│                            ││                                                │
╰─────────────────────2 of 6─╯│                                                │
╭─[3]─本地分支───────────────╮│                                                │
│* main ✓                    ││                                                │
╰─────────────────────1 of 2─╯│                                                │
╭─[4]─提交历史───────────────╮│                                                │
│○ c00ffee 改进代码… 1 小时前││                                                │
╰────────────────────1 of 12─╯╰────────────────────────────────────────────────╯
```

- **Left**: `[1] 状态` (project → branch, ↑ahead ↓behind, dirty counts), `[2] 文件 · 变更` grouped by architecture module (`[●]` staged, `[◐]` partly staged, `[ ]` not staged), `[3] 本地分支` and `[4] 提交历史` (`○ hash subject [module] time`). Each box shows `N of M` for its selection. Branches and commits stay visible even when the working tree is clean.
- **Right**: `[0]` previews the selected item: the file's unstaged or staged diff, a commit's files and diff, or a branch with all worktrees. With a clean tree it shows the current branch and the latest commit.
- **Diff colors**: file headers gold with a rule, `@@` cyan, removed lines on dark red, added lines on dark green, and the changed words of a modified line highlighted. `--once` without a terminal prints plain text.
- **Focus**: the focused box has a bright green border, the others grey. On a terminal under 20 rows (a tmux bottom pane) the status box is left out; the focused box gets the room and the other two keep three rows each. Under 76 columns or 11 rows the workbench is one column: the focused box above, the preview below.
- **Mouse**: click a box, its title or a row to focus it and select that row (click the selected row again for `Enter`; click `[ ]` to stage). The wheel scrolls the box under the pointer; over the preview it scrolls the diff.
- **Keys**: `Tab` cycles the boxes, `b` branches, `l` log, `j`/`k` select, `J`/`K` or `PgUp`/`PgDn` scroll the diff, `s`/`Space` stage, `S` all, `c` commit, `u` discard, `P` push, `t` staged/unstaged side, `v` source, `r` request, `f` file tree.

### Live drift

On a real project, cards that no longer match the code are marked: `!缺失` (red border) when the linked source is gone, `△变动` when it changed. The context bar shows the totals in all four views (Git included) whenever there is any drift, for example `⚠ 2 源码缺失 · 3 源码已变`; in narrow terminals it shortens to `⚠ 缺2 变3`, then `⚠5`. The detail panel (`d`) shows the exact reason plus how to sync. Planned cards and cards without linked code are never marked. The read-only demo shows none of this.

With the hooks from `glasspipe setup`, the AI checks the code and updates drifted cards before its turn ends, the first time it sees a new drift signature (HEAD, uncommitted paths and drifted cards). The same signature is reported once, and a card can stay `△变动` while its change is uncommitted. You can also ask the AI directly: *「用 Glasspipe check_drift 并把看板同步到最新源码」*. `glasspipe drift` lists the same cards from the shell. Details: **[Live Sync](live-sync.md)**.

---

## 2. Recommended tmux 4-Pane Setup

If you work with terminal AI agents (Claude Code, Codex CLI, Antigravity), putting `glasspipe tui` in the bottom-left pane gives every agent full height on the right while keeping the live map visible:

```text
┌────────────────────────────┬───────────────────────────────────┐
│        Main Agent          │           Claude Code             │
│        (45% × 65%)         │            (55% × 50%)            │
│                            ├───────────────────────────────────┤
├────────────────────────────┤              Codex                │
│      glasspipe tui         │            (55% × 50%)            │
│        (45% × 35%)         │                                   │
└────────────────────────────┴───────────────────────────────────┘
```

Useful tmux tips:
- **Zoom full-screen anytime**: Focus the `glasspipe tui` pane and press `Ctrl-b z`. Press `Ctrl-b z` again to snap back.
- **Enable mouse support** in `~/.tmux.conf` so clicks and wheel scrolling pass through cleanly:
  ```tmux
  set -g mouse on
  ```
- **Select & copy text**: Hold `Shift` (Linux/macOS) or `Option` (macOS Ghostty/iTerm2) while dragging with the mouse.
- **Quick split inside an existing tmux window**:
  ```bash
  tmux split-window -v -l 35% -c "$PWD" "glasspipe tui"
  ```

---

## 3. Controls & Shortcuts

### Mouse (SGR)
| Action | Effect |
|---|---|
| Click a top tab (`[1]` … `[4]`) | Switch between Work, User Flows, Architecture and the Git workbench |
| Single-click a card | Select it, highlight connected edges, update bottom summary |
| Click selected card again / double-click | Drill into `+N` sub-flow, jump to module, or open Detail modal |
| Click `←` in context bar | Return to parent board |
| Scroll wheel / `Shift` + wheel | Pan canvas vertically / horizontally, or scroll inside open modal |
| Click outside modal or `[×]` | Close modal |

### Keyboard
| Keys | Action |
|---|---|
| `1` / `2` / `3` or `Tab` | Switch views (Work / User Flows / Architecture) |
| `← ↑ ↓ →` or `h j k l` | Move selection spatially across cards |
| `H J K L` | Pan canvas manually |
| `Enter` | Drill into `+N` child board, jump from Work module to map, or open Detail |
| `Esc` | Close open modal first, then navigate up one board level |
| `Space` or `z` | Collapse or expand a branch in User Flows |
| `d` | Open Detail & behind-the-scenes trace modal |
| `v` | Open read-only source preview centered on the verified line (`[` / `]` to switch files) |
| `g` | Open unified `git diff` viewer (`[` / `]` to switch files) |
| `r` | Open inline change request composer (`Tab` cycles error scope, `Enter` submits) |
| `n` / `a` / `x` | Cycle pending reviews (`n`), approve (`a`), or reopen for changes (`x`) |
| `e` | Expand or collapse raw tool steps in Work view |
| `/` | Global search across error messages, titles, traces, and files |
| `R` | Rescan repository code landmarks |
| `?` | Toggle shortcut help modal |
| `q` or `Ctrl-C` | Exit TUI cleanly (restores terminal & mouse state; keeps daemon running) |

---

## 4. Troubleshooting

- **`Not a TTY` error**: Run `glasspipe tui --once` in piped or non-interactive environments.
- **Port already in use (exit code `4`)**: Another process owns port `3100`. Start or attach on a free port with `glasspipe tui --port 3101`.
- **Board looks empty**: The repo has not been mapped yet. Ask your connected AI client to run `map_project` (see [Daily Workflows](workflows.md)).
- **Cards stay marked `!缺失` / `△变动`**: Run `glasspipe doctor`. If the client's hooks are `missing`, run `glasspipe setup` and restart it (in Codex, approve the glasspipe hooks when asked). Otherwise ask the AI to sync the map. `△变动` can remain while the change is uncommitted; `glasspipe drift` shows each reason.
