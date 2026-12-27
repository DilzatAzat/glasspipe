# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 02:16
- **当前阶段**：**V1.3 第一阶段（单端口常驻守护进程 + 多标签页隔离 + 全局 CLI）已全部验收合入 `main` 并同步 GitHub**；待命启动 **V1.3 第二阶段（AI 客户端开放插件包 + IDE `.vsix` 扩展）**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前状态
- [x] **V1.3 第一阶段已全量落地并通过双路交叉审查与真机验收**：
  - **单端口常驻守护进程（`v13-server`）**：`startServer` 导出与 `main.ts`/`index.ts` 分离（`legacy` 兼容层隔离）、`httpPolicy.ts`（严格 loopback Host/Origin/Fetch-Metadata，取消通配 CORS）、`staticWeb.ts`（`glasspipe-manifest.json` 校验 + CSP/安全头 + 原始路径预检）、`daemon.ts`（`daemon.lock` 原子发布 + `control.sock` IPC `status/drain/stop/diag` + 优雅排空）、`projectRegistry.ts`/`projects.ts`（schema 2 事务注册、`resolve`/`acquire` 租约与 30s 宽限 / 10min LRU 回收、`.pipeline/boards.json` 一次性只读迁移）、`wsHub.ts`（每项目单调 `seq`/`stream_id`/`instance_id`、无阻塞首帧）、`mcpHttp.ts`/`tools.ts`（`resolve_project`、固定 `/mcp?project_id=`、四 Prompt 未绑定安全模板、按项目 presence）、`watcher.ts`/`sessions.ts`（跨 worktree/嵌套仓/同名报告归属隔离）；真机实测并修复 Chrome 404 upgrade TCP `ECONNRESET` 崩溃隐患。
  - **多标签页 URL 隔离（`v13-web`）**：`projectRoute.ts`（`/?project=<id>` 唯一选择源、`pushState`/`popstate`）、`transport.ts`（同源相对路径 + 结构化 `ApiError`）、`useBoards.ts`/`boardStream.ts`（代际/流序号防乱序与缺口重拉）、Vite 四路径开发代理、`Welcome`/`HarnessView` 单端口与 `glasspipe setup` 接入文案。
  - **全局 CLI 与四客户端安全 Setup（`v13-cli-core` + `v13-cli-setup`）**：`glasspipe [dir]` / `status` / `stop` / `mcp`（stdio ↔ StreamableHTTP 代理，EOF 不停守护进程，写操作不重放）/ `setup`（Codex / Claude Code / Cursor / Antigravity 用户级保注释写入、`env:{}` 归一化、HOME/dotfiles/Homebrew 安全判定、漂移检测、回执与精准 `--undo`）、`scripts/build-release.mjs` 离线打包与 `start.sh` 开发脚本升级、`SKILL.md`/`README.md` 同步。
  - **全量验放结果**：6 套 legacy 回归 **594/594** · V1.3 服务端套件 **266/266** · 真实全栈 `npm run test:v13` **284/284**（含 20 并发单实例、离线 tarball 安装升级、双项目同节点隔离、四客户端 setup/undo）· Playwright 实机双标签页与 1440/1280 验收 **17/17** · 7 项禁词 `web/src` / `web/dist` / `cli/dist/web` 全为 **0**。

## 下一步待办（按优先级）
1. **V1.3 第二阶段（开放插件包 + IDE 扩展）**：
   - AI 客户端开放插件包：`scripts/build-plugins.mjs` + `.agents/plugins/marketplace.json`（Codex）+ `.claude-plugin/marketplace.json`（Claude Code）+ `plugins/{codex,claude,antigravity}/glasspipe/`，基于 `glasspipe mcp` 封装并走各自官方 validator；
   - IDE 通用扩展（`.vsix` · Cursor / VS Code）：`extensions/vscode/` 侧边栏复用同源 web + `transport.ts` 宿主页桥接，支持多根工作区跟随与点击源码跳行。
2. **低优技术债（可穿插处理）**：
   - Windows named pipe IPC 与跨平台 opener 实机验证；
   - `T-1227-28` / `T-1227-29` 历史 P2 项（Windows 原生路径函数、字素截断、阶段合并口径、运行列表共用时钟、4 个无样式 class 清理）；
   - 下个大版本移除已标记 `Deprecation` 的旧路由/工具（`/api/projects/active`、`/notes`、`/verify`、`assign_task`、`log_detail`、`rollup.ts`、`map_entry_flow`）。

## 有效约束
- 不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.3 Phase 1**：单端口常驻守护进程 + 多标签页 `/?project=<id>` 隔离 + 全局 CLI `glasspipe` / `glasspipe setup`（legacy 594/594 + server 266/266 + full `test:v13` 284/284 + live browser 17/17）。
- **V1.2.2**：前后端架构去重、证据驱动宏观精准度、1440/1280 首屏与 UI 视觉精修（594/594 + 24/24）。
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
