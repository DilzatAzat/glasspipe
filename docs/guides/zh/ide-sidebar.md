# VS Code / Cursor 侧边栏教程（`.vsix`）

[English](../ide-sidebar.md) &nbsp;|&nbsp; **简体中文** &nbsp;|&nbsp; [← 返回主页](../../../README_zh.md)

Glasspipe 扩展把完整可交互界面嵌进 VS Code（`^1.85.0`）和 Cursor 的左侧活动栏里：看图、点代码直接跳行到编辑器、提修改要求、审 `git diff` 点通过或退回，全部在 IDE 里完成，不用切浏览器。

<p align="center">
  <img src="../../assets/preview-vscode.png" alt="Glasspipe 在 VS Code / Cursor 左侧边栏中点选节点并直达右侧源码行" width="100%" />
</p>

---

## 1. 打包并安装 `.vsix`

先确认本机已经装好全局 `glasspipe` CLI（见[安装步骤](../../../README_zh.md#安装)），然后打包并安装扩展：

```bash
cd /path/to/glasspipe
npm run package:vscode

# VS Code
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix

# Cursor
cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

安装完成后重载编辑器窗口即可。

---

## 2. 打开侧边栏与多根工作区切换

1. 打开一个**本机受信任的**项目目录（`file://`）。
2. 点击左侧活动栏里的 **Glasspipe** 图标。
3. 不同工作区的行为：
   - **单目录工作区**：自动跟随当前项目。
   - **多根工作区**：优先跟随当前正在编辑的文件所属目录；也可以按 `Cmd/Ctrl + Shift + P` 运行 **`Glasspipe: 选择工作区文件夹`**（`glasspipe.selectFolder`）手动固定到某一个根目录。
   - **未信任 / 远程 SSH / 虚拟工作区**：扩展会主动拦截并提示不支持，不会对不可信目录执行本机 CLI，也不会把远程路径错传给本机服务。

---

## 3. 侧边栏里的常用操作

- **三视图切换**：在窄侧边栏（`>=310px` 自适应排版）内直接切换「用户全流程」「系统架构」「工作白盒」。
- **点代码直接跳行**：打开节点源码预览后点击**「在编辑器打开」**，编辑器会直接打开对应文件并跳到高亮行。
  - 扩展内置 `pathGuard` 独立校验路径，拦截 `..`、`.git`、`node_modules`、`.env*`、`.pem`、`.key` 和指向工作区外的软链接。
- **侧边栏内读写闭环**：
  - 选任意节点或报错提交修改要求；
  - 在工作白盒里直接对受影响模块发起干涉；
  - 查看统一 `git diff` 并点「确认通过」或「还要再改」；
  - 触发重新扫描，或删除已结束的非会话运行记录。
- **可选在浏览器打开**：需要大屏时，可点顶栏菜单或命令面板执行 `Glasspipe: 在浏览器中打开项目地图`。

---

## 4. 扩展命令与配置项

### 命令面板（`Cmd/Ctrl + Shift + P`）
| 命令 ID | 用途 |
|---|---|
| `glasspipe.open` | 在默认浏览器中打开当前绑定的项目地图 |
| `glasspipe.refresh` | 重新解析当前工作区目录并刷新侧边栏 |
| `glasspipe.selectFolder` | 在多根工作区中选择或固定目标目录 |

### 可选配置（`settings.json`）
```json
{
  "glasspipe.cliPath": "/absolute/path/to/glasspipe",
  "glasspipe.port": 3100
}
```

- `glasspipe.cliPath`：当编辑器环境变量 `PATH` 里找不到 fnm/nvm 安装的全局 `glasspipe` 时，手动填 `which glasspipe` 的绝对路径。
- `glasspipe.port`：需要指定后台服务端口时填写（默认自动读取 `~/.glasspipe/daemon.json`，否则为 `3100`）。

关闭编辑器窗口或切换文件夹只会清理当前窗口的连接，不会停掉共享的 `glasspipe` 后台服务。
