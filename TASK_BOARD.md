# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 15:35
- **当前阶段**：V0.4 可读性全面重构 + 通用本地实时 Agent 感知器
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1225-05`（Claude Code / `feat/v04-server`）：新增通用本地实时感知器 `watcher.ts`（自动扫描目标项目及 worktree 下的运行中 Agent 进程、Git 脏文件、近期提交、`/tmp/agent-reports/<project>`，自动匹配节点路径并推送 `activity_updated`）+ 放宽布局间距（`400/210`、`390/215`）
- [ ] `T-1225-06`（Codex / `feat/v04-web`）：可读性大改版（可收起左侧全局层级大纲树、`296px` 舒展卡片、行为树隐藏冗长路径噪音、保底清晰缩放 `≥80%`、贴合内容的分层框、顶栏实时活动雷达面板与节点被动改动/近期变更高亮冒泡）

## 已完成里程碑
- [x] **V0.3 无限层级下钻架构与行为树**（`6d7d314`，已推 GitHub）
- [x] **V0.2 架构视图与外部项目支持**（`689442f`）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 合入 V0.4 并推送 GitHub `origin/main`
2. 双项目真机验货：
   - **`tripo-developer-platform-audit`（AuditBot · 纯飞书交互机器人）**：验证非 Web 4 层项目也能把所有飞书命令、卡片回调、审计流与报错分支清晰树状呈现
   - **`skill-platform`**：同步 `v0.7.0` 架构并验证被动感知器实时显示运行中 Agent 与近期改动痕迹
3. 后续迭代 V0.5：`npx glasspipe mcp`（Stdio+HTTP 双模）、`glasspipe init`、画布双向批注与开源 `README.md`

## 阻塞项
- 无
