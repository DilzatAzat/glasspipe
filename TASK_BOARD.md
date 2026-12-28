# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 19:16
- **当前阶段**：**V1.4.1 体验打磨与 `ai` 4 窗格启动集成已收官并合入 `main`**（2D 画布排线/卡片/宽屏与 90×16 紧凑窗格全面打磨 + 本机全局 CLI 重装验收完成 + `~/start-agents.sh` 切换为左下 `glasspipe tui` 4 窗格布局），下一步推进 **V1.4 Step 3（AI 客户端原生内嵌 · MCP Apps `ui://`）**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 下一步待办（按优先级）
1. **V1.4 Step 3 · AI 客户端原生内嵌（MCP Apps · `ui://`）**：在 Glasspipe MCP 服务增加 `ui://` 交互组件，让支持 MCP Apps 的图形化 AI 客户端在对话窗内直接展示可交互架构图与工作流。
2. **分发与低优技术债**：按需发布 npm / GitHub Release（对外发布前人工确认）；Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本清理 `Deprecation` 旧路由。

## 有效约束
- **tmux 默认布局**：`ai <项目目录>`（`~/start-agents.sh`）采用 4 窗格——左侧上 65% Antigravity + 下 35% `glasspipe tui`（取代 `lazygit`，需要全屏大图时用 `Ctrl-b z` 一键放大），右侧上 50% Claude Code + 下 50% Codex；TUI 同时适配 90×16 紧凑左下窗格与 140×18 宽横条，默认全宽 2D 画布、按需居中模态浮层。
- **零独立浏览器依赖**：IDE 嵌侧边栏全闭环、终端嵌 2D TUI、图形化 AI 客户端嵌对话窗。
- 绝不在被观测业务仓库写入 `.pipeline/`；TUI/Web 自有文案零 7 项内部工程术语（源码/diff/报错/span 原文直出）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.4.1 打磨 + `ai` 4 窗格集成**（2026-12-28）：根治 `ARCH` 边标签撞框与 fan-out 干线堆叠/同列双源合流、4 行卡片副标题保留、`JOURNEY` 宽屏边标签、`WORK` 6 阶段 140 列一屏展示、底栏去 `· › ·` 与精准上下文快捷键及醒目 `[滚动 …]`（`test:tui-canvas` 11/11 + `test:tui` 30/30 + 禁词 0），已重装本机全局 `glasspipe` 并升级 `~/start-agents.sh`。
- **V1.4 Step 1–2**（`2ed4b9b`）：终端原生 TUI 底座 `glasspipe tui` + IDE 侧边栏零浏览器全闭环读写（`test:vscode` 83/83）。
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏（`test:v13` 284/284 + `test:plugins` 全绿）。
- **V1.1–V1.2.2**：双维度切换、黑盒透视、宏观工作白盒与按模块干涉。
