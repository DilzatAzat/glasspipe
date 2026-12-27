# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 19:11
- **当前阶段**：V1.2.2 架构去重、宏观精准度与 UI 视觉体验精修（暂缓 V1.3，先把当前三大白盒支柱打磨到极致）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main` @ `5a35a3c`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做（已落盘断点）
- [ ] `T-1227-26`（Claude Code · tmux 后台执行中）：分支 `polish-server`（`/Users/dilzay/projects/glasspipe-polish-server`），按 `/tmp/agent-reports/glasspipe/T-1227-24.md` 执行后端 P0 宏观精准度修复（复合命令按段分类、目录前缀兜底 `inferred`、去重 `macro_summary` ≤40 字、极短 `phase.summary` ≤16 字）+ P1 公共模块抽取（`proc.ts`/`atomic.ts`/`paths.ts`、`layout.ts` 瘦身、中文 Demo、`requests` 路径加固）。回执将写入 `/tmp/agent-reports/glasspipe/T-1227-26.md`。
- [x] `T-1227-25`（Codex 6.3 Astra · 已完工）：前端架构去重、交互断点与视觉高级感深度审计已完成，报告位于 `/tmp/agent-reports/glasspipe/T-1227-25.md`。

## 新会话接手后的精确下一步（按顺序执行）
1. 阅读 `/tmp/agent-reports/glasspipe/T-1227-25.md`（Codex 前端/视觉审计）并检查 `T-1227-26`（Claude `polish-server`）是否已完工。
2. 建 `polish-web` worktree，派 **Codex 6.3 Astra** 执行前端去重、交互修复与 UI 视觉精修（含解决首页 8 入口溢出、抽屉横移与重复文件行、切换维度丢失下钻路径、合并重复顶部状态层与精简 38KB CSS）。
3. 交叉审查 `polish-server` 与 `polish-web`，收敛合并至 `main`，同步增量更新 `glasspipe` 自身地图补齐 V1.2 新文件锚点，重启实时服务并做 1440×900 & 1280×800 对比截图验收、清理 worktree、推送 GitHub。
4. 精修验收通过后再启动 **V1.3 入口生态**（Codex 方案已就绪：`/tmp/agent-reports/glasspipe/T-1227-17.md`）。

## 有效约束
- 不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`。

## 里程碑摘要
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480 测试全通）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
