# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 15:21
- **当前阶段**：V0.3 无限层级下钻架构与交互/报错行为树已合入并同步 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] 用 V0.3 深度渲染目标项目 `skill-platform` 的 4 层完整交互与报错行为树，供用户直接基于画布审视并优化 `skill-platform`

## 已完成里程碑
- [x] **V0.3 无限层级下钻架构与交互/报错行为树**（`T-1225-03` + `T-1225-04`）：
  - `server/`：新增 `view_mode: 'tree'`、`parent_board_id`/`child_board_id`、`kind`（`module`/`page`/`action`/`branch`/`outcome`/`error`）、`trigger`/`outcome`/`error_cases`、左→右无重叠树状自动布局（`360/185`，3,000 次随机图零重叠）、`get_pipeline_context` 递归 `child_board_summary` 与环路保护
  - `web/`：顶部主 Tabs 仅展示根画布、无限层级点击/双击下钻与动态面包屑回溯、全祖先递归冒泡活跃 Agent 与卡点状态（不限前端层）、6 种节点类型视觉卡片、抽屉完整展示触发条件/预期产出/逐条报错详情与子树直达入口
- [x] **V0.2 架构视图与外部项目支持**（`689442f`）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 检验 `skill-platform` 4 层行为树的可读性与优化工作流
2. 规划 **V0.4 开源分发与双向共创**：
   - `npx glasspipe mcp`（Stdio → Local HTTP 桥接）与 `npx glasspipe init`（一键注入 Claude/Codex/Cursor/Windsurf 规则）
   - 画布双向协作：节点拖拽位置写回 + 人类在任意节点写批注/优化意见（`human_notes`）让 Agent 通过 `get_pipeline_context` 读回
   - 开源 `README.md` 与 MIT License

## 阻塞项
- 无

## 有效约束
- **核心定位**：顶层是清晰的项目系统架构图，任意模块/页面/功能节点均可通过 `child_board_id` 无限下钻到 `page / action / branch / outcome / error` 行为树，任何深层的 Agent 施工/卡点都会逐层冒泡到所有祖先节点
- **GitHub 持续同步**：每次里程碑合入 `main` 后自动同步推送 `origin/main`
