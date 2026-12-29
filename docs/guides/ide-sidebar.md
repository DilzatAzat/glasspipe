# VS Code & Cursor Sidebar Guide (`.vsix`)

**English** &nbsp;|&nbsp; [简体中文](zh/ide-sidebar.md) &nbsp;|&nbsp; [← Back to README](../../README.md)

The Glasspipe extension embeds the full read-write UI inside the VS Code (`^1.85.0`) or Cursor Activity Bar. You can inspect user flows, system architecture, and live agent runs, jump straight to source lines in your editor, queue change requests, and approve `git diff` without opening an external browser.

<p align="center">
  <img src="../assets/preview-vscode.png" alt="Glasspipe VS Code and Cursor sidebar next to source code" width="100%" />
</p>

---

## 1. Build & Install the `.vsix`

Make sure the global `glasspipe` CLI is already installed (see [Install](../../README.md#install)), then package and install the extension:

```bash
cd /path/to/glasspipe
npm run package:vscode

# VS Code
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix

# Cursor
cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

Reload the editor window after installing.

---

## 2. Opening & Choosing a Workspace Folder

1. Open a **trusted local** folder (`file://`).
2. Click the **Glasspipe** icon in the Activity Bar on the left.
3. Behavior by workspace type:
   - **Single folder**: Follows that folder automatically.
   - **Multi-root workspace**: Follows the folder of your active editor tab, or lets you pin a specific folder via Command Palette → **`Glasspipe: 选择工作区文件夹`** (`glasspipe.selectFolder`).
   - **Untrusted / remote / virtual workspaces**: Refused intentionally so the extension never runs local CLI commands on untrusted folders or mismatched remote paths.

---

## 3. What You Can Do Inside the Sidebar

- **Switch views**: Toggle between **User Flows**, **System Architecture**, and **Work** right inside the narrow sidebar (`>=310px` responsive layout).
- **Jump straight to source lines**: Open any card's source preview and click **Open in Editor** (`在编辑器打开`) to jump the editor cursor directly to the exact 1-based line.
  - Every file path is independently validated by the extension's `pathGuard` before opening (`..`, `.git`, `node_modules`, `.env*`, `.pem`, `.key`, and escaping symlinks are rejected).
- **Full read-write loop**:
  - Submit change requests on any node or specific error case.
  - Intervene directly on touched modules in the **Work** view.
  - Review unified `git diff` and click **Approve** or **Request Changes**.
  - Trigger a repository rescan or delete finished non-session runs.
- **Open in Browser (optional)**: Available in the header menu if you ever want a full-screen window (`glasspipe.open`).

---

## 4. Extension Commands & Settings

### Commands (`Cmd/Ctrl + Shift + P`)
| Command ID | Purpose |
|---|---|
| `glasspipe.open` | Open the bound project's map in your default browser |
| `glasspipe.refresh` | Re-resolve the active workspace folder and refresh the sidebar |
| `glasspipe.selectFolder` | Pick or pin a folder in a multi-root workspace |

### Settings (`settings.json`)
```json
{
  "glasspipe.cliPath": "/absolute/path/to/glasspipe",
  "glasspipe.port": 3100
}
```

- `glasspipe.cliPath`: Optional explicit path to the `glasspipe` binary if your editor's `PATH` does not include your Node/fnm/nvm global bin directory.
- `glasspipe.port`: Optional daemon port override (defaults to whatever port `~/.glasspipe/daemon.json` points to, or `3100`).

Closing a window or switching folders cleans up only that window's connection; it never stops the shared `glasspipe` daemon.
