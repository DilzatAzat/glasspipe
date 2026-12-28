# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 18:05
- **当前阶段**：**V1.4.1 已收官并合入 `main`**（tmux 方案 A 全宽 2D 框线画布 + SGR 鼠标交互 + 本机全局 CLI 重装验收完成），下一步推进 **V1.4 Step 3（AI 客户端原生内嵌 · MCP Apps `ui://`）**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 下一步待办（按优先级）
1. **V1.4 Step 3 · AI 客户端原生内嵌（MCP Apps · `ui://`）**：在 Glasspipe MCP 服务增加 `ui://` 交互组件，让支持 MCP Apps 的图形化 AI 客户端在对话窗内直接展示可交互架构图与工作流。
2. **tmux 方案 A 一键启动集成（可选）**：如需 `ai <项目目录>` 自动按方案 A 切出 5 窗格（上左 Antigravity、上右 Claude/Codex、底部 70% Glasspipe TUI + 30% lazygit），按用户确认后再改动启动脚本。
3. **分发与低优技术债**：按需发布 npm / GitHub Release（对外发布前人工确认）；Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本清理 `Deprecation` 旧路由。

## 有效约束
- **tmux 标准布局 = 方案 A**（底部宽横条 ~70% 宽 × ~32% 高常驻 `glasspipe tui`，右侧 ~30% 为 `lazygit`）；TUI 默认全宽 2D 画布、按需居中模态浮层。
- **零独立浏览器依赖**：IDE 嵌侧边栏全闭环、终端嵌 2D TUI、图形化 AI 客户端嵌对话窗。
- 绝不在被观测业务仓库写入 `.pipeline/`；TUI/Web 自有文案零 7 项内部工程术语（源码/diff/报错/span 原文直出）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.4.1**（2026-12-28）：方案 A 2D 框线画布 + SGR 鼠标交互（`test:tui-canvas` 6/6 + `test:tui` 24/24 + `test:vscode` 83/83 + `test:plugins` 全绿 + `test:v13` 284/284 + 禁词 0），已重装本机全局 `glasspipe` 并实机验证。
- **V1.4 Step 1–2**（`2ed4b9b`）：终端原生 TUI 底座 `glasspipe tui` + IDE 侧边栏零浏览器全闭环读写。
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏。
- **V1.1–V1.2.2**：双维度切换、黑盒透视、宏观工作白盒与按模块干涉。
