# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 15:55
- **当前阶段**：V0.4 可读性全面重构 + 通用本地实时 Agent 感知器已上线并同步 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] 双项目真机实测与视觉复核：AuditBot（纯飞书交互行为树）+ `skill-platform`（实时 Agent 进程与 `v0.7.0` 改动自动感知）

## 已完成里程碑
- [x] **V0.4 可读性大改版 + 通用本地实时活动感知器**（`T-1225-05` + `T-1225-06`）：
  - `server/`：新增零 tmux 耦合的通用本地实时感知器 `watcher.ts`（自动扫描目标项目与全部 git worktree 中的运行中 Agent 进程、实时脏文件、近期提交与 `/tmp/agent-reports/<project>`，自动匹配节点路径并推送 `activity_updated`，纯运行时不污染 `boards.json`）；放宽布局间距（tree `400/210`，architecture `390/215`）
  - `web/`：新增可收起左侧全局层级大纲树 `OutlineSidebar`、顶栏实时活动雷达弹层 `ActivityRadar`、`296px` 舒展卡片（行为树卡片去路径噪音、完整双行标题与报错摘要）、`≥80%` 可读缩放保底、按列贴合内容的轻分组框（无 `layer` 项目支持自由拓扑），节点实时改动/近期变更高亮并沿所有祖先与大纲树冒泡
- [x] **V0.3 无限层级下钻架构与交互/报错行为树**（`6d7d314`）
- [x] **V0.2 架构视图与外部项目支持**（`689442f`）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 规划 **V0.5 开源分发与双向共创**：
   - `npx glasspipe mcp`（Stdio → Local HTTP 桥接）与 `npx glasspipe init`（一键注入 Claude Code / Codex / Cursor / Windsurf 规则）
   - 画布双向协作：节点拖拽位置写回 + 人类在任意节点写优化批注（`human_notes`）让 Agent 通过 `get_pipeline_context` 读回
   - 页面内一键切换本地项目目录 + 开源 `README.md` / MIT License

## 阻塞项
- 无

## 有效约束
- **核心定位**：不限架构形态（Web / 飞书 Bot / CLI / AI Pipeline 均适用），支持无限下钻行为树 + 主动 MCP & 被动本地 Agent/Git 实时感知双通道
- **GitHub 持续同步**：每次里程碑合入 `main` 后自动同步推送 `origin/main`
