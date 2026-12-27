# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 21:48
- **当前阶段**：V1.2.2 精修已全部验收合入 `main` 并同步 GitHub；待命启动 **V1.3 入口生态**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前状态
- [x] **V1.2.2 后端精准度与去重瘦身（`polish-server` 已合入 `main`）**：
  - 独立 Shell 词法分类器 `shell.ts` + 真实会话全命令侧通道分类（不污染广播）、基于原始步骤事实的证据驱动 `macro_summary`（≤40 字）与短 `phase.summary`（≤16 字）+ `phase.detail`、逐文件目录兜底 `inferred` + `unmapped_hot_files`、稳定会话 span ID（`SS-<sha1>`）、工作树文件事实 freshness 节流。
  - 抽取公共模块 `proc.ts`/`atomic.ts`/`paths.ts`/`nodeindex.ts`、`requests` 路径防穿越、`layout.ts` 瘦身（−164 行，增量占格防重叠）、中文 Demo 重写、旧接口加 `Deprecation` 标记。
  - 全部 6 套回归套件 **594/594** 通过（`125/107/76/113/59/114`）。
- [x] **V1.2.2 前端去重、交互修复与 UI 视觉精修（`polish-web` 已合入 `main`）**：
  - 单一互斥状态层（`workContext.ts` + `WorkspaceBar.tsx`）、高扇出根图高度预算（8+1 首屏 1440/1280/1024 零溢出零重叠）、边标签宽度预算、长项目名顶栏防遮挡、三段式抽屉（`SourcePanel` 同位置去重、`RequestReview` 请求与 revision 钉住、`IntentComposer` 干涉免滚聚焦）、结论优先工作白盒（`WorkSummary`/`PhaseTrack`/`ModuleList` + 共用 `SpanFacts`）、跨视图状态恢复与定时器零布局重算。
  - CSS 拆分收敛 6 文件，源码净减 **43%**（48.1KB → 27.4KB，dist CSS 21.75KB）；7 项禁词扫描 `src`/`dist` 为 0。
- [x] **Glasspipe 自身地图增量补齐与双分辨率实机验收**：
  - 通过实时 MCP `upsert_nodes` 增量补齐 38 个 V1.2/V1.2.2 源码文件（61/61 全覆盖、115 个定位、0 个 `missing`）。
  - `verify-live.mjs` 实机 4 项目（`skill-platform` / `auditbot` / `glasspipe` / `demo`）× 2 分辨率（1440×900 & 1280×800）**24/24 PASS**（截图位于 `/tmp/glasspipe-v122-live/`）。

## 下一步待办（按优先级）
1. **启动 V1.3 入口生态**（按用户指令开启，方案已就绪：`/tmp/agent-reports/glasspipe/T-1227-17.md`）：
   - 单端口常驻守护进程（`localhost:3100` 同时托管前端 + REST + WS + MCP）、多标签页 `/?project=<id>` 隔离、按 `project_dir` 自动挂载；
   - 全局 CLI `glasspipe` / `glasspipe setup`、AI 客户端开放插件包、IDE 通用扩展（`.vsix`）。
2. **低优技术债（可穿插处理）**：
   - `T-1227-28` 遗留 P2-3..P2-5（Windows 原生路径函数、字素截断、阶段合并口径）与 Codex JSONL 专项单测；
   - `T-1227-29` 遗留 P2-5/P2-6（运行列表共用时钟、4 个历史无样式 class 清理）；
   - 下个大版本移除已标记 `Deprecation` 的旧路由/工具（`/notes`、`/verify`、`assign_task`、`log_detail`、`rollup.ts`、`map_entry_flow`）。

## 有效约束
- 不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.2.2**：前后端架构去重、证据驱动宏观精准度、1440/1280 首屏与 UI 视觉精修（594/594 后端测试 + 24/24 实机视觉断言）。
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
