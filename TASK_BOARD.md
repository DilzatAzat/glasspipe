# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 14:52
- **当前阶段**：**V1.4 Step 1（终端原生 TUI `glasspipe tui`）与 Step 2（IDE 侧边栏零浏览器全闭环读写）已全部双路交叉审查并合入 `main` 同步 GitHub**；待命启动 **Step 3（AI 客户端 MCP Apps `ui://` 对话窗原生内嵌）**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前状态
- [x] **V1.4 Step 1 · 终端原生 TUI（`v14-tui` · §8）**：
  - `cli/src/tui/{width,input,model,client,state,render,index}.ts` + `cli/src/cli.ts`（`glasspipe tui [dir] [--port N] [--view work|journey|arch] [--once] [--width N] [--height N]`），零新增运行时依赖；精确东亚 CJK/Emoji 列宽、ECMA-48 转义过滤（不误触 Alt 键）、宽分屏（`>=96` 列）与窄 tmux 侧栏自适应、三视图实时浏览、原文保留的源码/`git diff` 预览、终端内中文提要求与验收退回；`scripts/test-tui.mjs` **15/15 通过**（含真实 daemon/MCP、真实 POSIX PTY 与 `--once` 黑盒）。
- [x] **V1.4 Step 2 · IDE 侧边栏全闭环读写（`v14-vscode-rw` · §9）**：
  - `extensions/vscode/src/bridge.ts` + `web/src/transport.ts` 扩展 5 类写操作白名单（`createRequest`/`updateRequest`/`deleteRequest`/`rescan`/`deleteRun`，64 KB UTF-8 上限、bound `project_id` 强制注入、跨项目非 2xx 归一 `409 PROJECT_MISMATCH`、写断网 `retryable: false`、真实 loopback `origin` 透传），侧边栏内一站完成提要求、干涉模块、审 diff 确认通过/退回、重扫与删记录，全程无需打开浏览器；`npm run test:vscode` **83/83 通过**，产出 `glasspipe-1.3.0.vsix`（147.65 KB）并通过真机 VS Code CLI 隔离安装验证。
- [x] **全量回归结果**：
  - `test:tui` **15/15** · `test:vscode` **83/83** · `check:plugins` + `test:plugins` 全绿 · `test:v13` **284/284**（顺带修复 `DELETE /mcp` 释放 presence 竞态）· 7 项禁词在 6 处代码与构建产物全为 **0**。

## 下一步待办（按优先级）
1. **V1.4 Step 3 · AI 客户端原生内嵌（MCP Apps · `ui://`）**：在 Glasspipe MCP 服务增加 `ui://` 交互组件，让支持 MCP Apps 的图形化 AI 客户端对话窗内直接显示可交互 pipeline 卡片。
2. **本机实装试用与分发**：在 Ghostty / tmux 与真实 VS Code / Cursor 桌面实装 `glasspipe` + `.vsix` 跑真实业务仓打磨体验；按需发布 npm / GitHub Release（对外发布前人工确认）。
3. **低优技术债**：Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本移除已标记 `Deprecation` 的旧路由与工具。

## 有效约束
- **零独立浏览器依赖**：IDE / ADE 嵌侧边栏全闭环、终端嵌 TUI、图形化 AI 客户端嵌对话窗（浏览器页面仅作可选兜底）。
- 绝不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面与 TUI 自身文案零 7 项内部工程术语（源码/diff/报错按原文展示）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.4 Step 1–2**：终端原生 TUI `glasspipe tui` + IDE 侧边栏零浏览器全闭环读写（`test:tui` 15/15 + `test:vscode` 83/83 + `test:plugins` 全绿 + `test:v13` 284/284）。
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏。
- **V1.2.1–1.2.2**：宏观工作白盒 + 按模块干涉 + 证据驱动精准度与 UI 精修。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机语义、抽屉「黑盒透视」时间轴。
