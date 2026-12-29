# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-29 11:58
- **当前阶段**：**V1.4 全阶段收官并合入 `main`**（Step 1 终端 2D TUI + `ai` 4 窗格集成 · Step 2 IDE 侧边栏零浏览器全闭环 · Step 3 AI 客户端原生内嵌 MCP Apps `ui://glasspipe/viewer` 全量验收通过并重装本机全局 CLI）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 下一步待办（按优先级）
1. **实机宿主验收与体验微调**：在支持 MCP Apps 的图形化 AI 客户端（Claude Desktop / Cursor / VS Code Chat）中实机调用 `show_glasspipe` 体验对话窗内嵌交互视图，按实机反馈微调。
2. **分发与低优技术债**：按需发布 npm / GitHub Release / 插件目录（对外发布前人工确认）；Windows named pipe IPC 与跨平台 opener 实机验证；下个大版本清理 `Deprecation` 旧路由。

## 有效约束
- **三大零浏览器原生内嵌入口已全线闭环**：
  - **终端**：`ai <项目目录>`（`~/start-agents.sh`）默认 4 窗格（左侧上 65% Antigravity + 下 35% `glasspipe tui`，右侧上 50% Claude Code + 下 50% Codex；`Ctrl-b z` 一键全屏放大）。
  - **IDE**：VS Code / Cursor `.vsix` 侧边栏全读写闭环（`test:vscode` 83/83）。
  - **图形化 AI 客户端**：MCP Apps（`io.modelcontextprotocol/ui` · `2026-01-26`）`ui://glasspipe/viewer` 单文件自包含内嵌视图（`show_glasspipe` + `glasspipe_app_read`/`mutate`，沙箱 iframe 零外链、支持「发回对话」`ui/message`）。
- 绝不在被观测业务仓库写入 `.pipeline/`；全库（`server/src` / `cli/src` / `web/src` / `cli/dist`）7 项禁词为 0（源码/diff/报错/span 原文直出）。
- **README 同步规则（长期约束）**：后续每次产品或功能升级必须同步更新根目录 `README.md`（英文）、`README_zh.md`（简体中文）、`docs/i18n/README.{zh-TW,ja,ko,es}.md`（6 语言切换）、`docs/guides/` 分场景教程及 `docs/assets/` 视觉截图/图示（并经 `npm run build:release` 同步至 `cli/README.md`），且保持平实工程表达、零 AI 套话。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.4 Step 3 · MCP Apps `ui://`**（2026-12-29）：服务端 `ui://glasspipe/viewer`（`text/html;profile=mcp-app`）+ `show_glasspipe` + 8 读 5 写 App 桥接工具 + `mcpProxy.ts` 资源/能力透传 + 单文件内联打包 + 客端原生 JSON-RPC `postMessage` 桥接与深浅主题 + `SKILL.md` / 三端插件同步（`test:mcp-app` 服务端 7/7 + 客端 31/31、`test:tui-canvas` 11/11、`test:tui` 30/30、`test:vscode` 83/83、`test:plugins` 全绿、`test:v13` 284/284、全库禁词 0）。
- **V1.4.1 打磨 + `ai` 4 窗格集成**（2026-12-28）：2D 画布排线/卡片/宽屏与 90×16 紧凑窗格全面打磨，`~/start-agents.sh` 升级为左下 `glasspipe tui` 4 窗格布局。
- **V1.4 Step 1–2**（`2ed4b9b`）：终端原生 TUI 底座 `glasspipe tui` + IDE 侧边栏零浏览器全闭环读写。
- **V1.3**（`f3cad03`）：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 侧边栏。
- **V1.1–V1.2.2**：双维度切换、黑盒透视、宏观工作白盒与按模块干涉。
