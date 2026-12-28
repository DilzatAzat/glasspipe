# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 13:55
- **当前阶段**：**启动 V1.4「零浏览器窗口 · 全原生内嵌」主线**（并行推进 ① 终端 TUI `glasspipe tui` + ② IDE 侧边栏全闭环读写，随后推进 ③ AI 客户端 MCP Apps `ui://`）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做（V1.4 零浏览器全原生内嵌）
- [ ] **Step 1 · 终端 TUI（`v14-tui` · §8）**：`glasspipe tui [dir]` 原生嵌入 Ghostty / tmux 窗格，实时查看工作白盒阶段、用户全流程/系统架构树、源码预览、统一 `git diff` 验收与终端内标记修改要求（支持窄侧栏与宽分屏、精确 CJK 宽度、`--once` 快照）。
- [ ] **Step 2 · IDE 侧边栏全闭环读写（`v14-vscode-rw` · §9）**：扩展 `extensions/vscode/` 白名单桥接（`createRequest`/`updateRequest`/`deleteRequest`/`rescan`/`deleteRun`）与 `web/src/transport.ts`，在 VS Code / Cursor 侧边栏内完成看图、跳行、提要求、审 diff 验收全闭环，不再外跳浏览器。

## 下一步待办（按优先级）
1. **Step 3 · AI 客户端原生内嵌（MCP Apps · `ui://`）**：在 Glasspipe MCP 服务增加 `ui://` 交互组件，让支持 MCP Apps 的图形化 AI 客户端对话窗内直接显示可点击 pipeline；纯终端 AI 客户端搭配 tmux `glasspipe tui` 侧边窗格。
2. **本机安装试用与分发**：安装全局 `glasspipe` + `.vsix` 在真实工作流中打磨体验；按需发布 npm / GitHub Release（对外发布前人工确认）。
3. **低优技术债**：Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本清理已标记 `Deprecation` 的旧路由与工具。

## 有效约束
- **零独立浏览器依赖**：IDE / ADE 嵌侧边栏、终端嵌 TUI、图形化 AI 客户端嵌对话窗（浏览器页面仅保留作可选兜底）。
- 绝不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面与 TUI 零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏（`test:plugins` 全绿 + `test:vscode` 66/66 + `test:v13` 284/284 + 真机 VS Code VSIX 安装通过）。
- **V1.2.2**：前后端架构去重、证据驱动宏观精准度、1440/1280 首屏与 UI 视觉精修（594/594 + 24/24）。
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
