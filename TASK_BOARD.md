# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 15:28
- **当前阶段**：**推进 V1.4.1 终端 TUI 2D 框线架构画布 + 鼠标交互**（按用户拍板的 **tmux 方案 A：底部宽横条 ~70% 宽 × ~32% 高** 优化，全宽 2D 框线图 + 活跃连线高亮 + SGR 鼠标点击/滚轮 + 空间方向键导航）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做（V1.4.1 · 方案 A 2D 框线画布）
- [ ] **2D 图形与布局引擎（`v14-tui-canvas` · §8.4）**：`cli/src/tui/{canvas.ts,layout.ts}` + `scripts/test-tui-canvas.mjs`，实现 CJK 精确 2D CellBuffer、系统架构分层框线与正交箭头（选中节点连线高亮）、用户全流程树状主干、工作白盒横向阶段卡，以及 `140×18` / `100×14` / `60×24` 多尺寸验收。
- [ ] **鼠标交互与紧凑壳层（`v14-tui-shell` · §8.4）**：`cli/src/tui/{input.ts,state.ts,render.ts,index.ts}` + `scripts/test-tui.mjs`，启用与安全恢复 SGR 鼠标（点 Tab/卡片/双击下钻/滚轮平移/点外关浮层）、合并单行顶栏与底栏（释放 100% 宽度给画布）、空间 `←↑↓→` 卡片导航与居中模态浮层（详情/源码/diff/提要求/搜索）。

## 下一步待办（按优先级）
1. **本机重装并实机验收方案 A 2D 架构图**：打包重装全局 `glasspipe`，在 Ghostty / tmux 方案 A 底部横条中真机验收 2D 架构图与交互手感。
2. **V1.4 Step 3 · AI 客户端原生内嵌（MCP Apps · `ui://`）**：在 Glasspipe MCP 服务增加 `ui://` 交互组件，让图形化 AI 客户端对话窗内直接显示可交互 pipeline。
3. **分发与低优技术债**：按需发布 npm / GitHub Release（对外发布前人工确认）；Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本清理 `Deprecation` 旧路由。

## 有效约束
- **tmux 标准布局 = 方案 A**（上左 Antigravity、上右 Claude/Codex、底部 70% 宽 Glasspipe TUI + 30% 宽 lazygit）；TUI 默认全宽画图、按需弹浮层。
- **零独立浏览器依赖**：IDE 嵌侧边栏全闭环、终端嵌 2D TUI、图形化 AI 客户端嵌对话窗。
- 绝不在被观测业务仓库写入 `.pipeline/`；TUI 自身文案与 Web 零 7 项内部工程术语（源码/diff/报错按原文展示）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.4 Step 1–2**（`2ed4b9b`）：终端原生 TUI 底座 `glasspipe tui` + IDE 侧边栏零浏览器全闭环读写（`test:tui` 15/15 + `test:vscode` 83/83 + `test:plugins` 全绿 + `test:v13` 284/284）。
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏。
- **V1.1–V1.2.2**：双维度切换、黑盒透视、宏观工作白盒与按模块干涉。
