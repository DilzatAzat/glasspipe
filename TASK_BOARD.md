# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 15:03
- **当前阶段**：V0.3 无限层级下钻架构与交互/报错行为树升级
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1225-03`（Claude Code / `feat/v03-server`）：升级 `server/`（支持 `view_mode: tree`、`parent_board_id`/`child_board_id`、`kind`/`trigger`/`outcome`/`error_cases`、左→右无重叠树状自动布局、多层级下钻默认种子与 `get_pipeline_context` 子树摘要）
- [ ] `T-1225-04`（Codex / `feat/v03-web`）：升级 `web/`（无限层级下钻与面包屑回溯、全祖先递归冒泡活跃 Agent/卡点状态、树状节点类型视觉区分（页面/按钮/分支/产出/报错）、抽屉完整展示触发条件/预期产出/逐条报错详情）

## 已完成里程碑
- [x] **V0.2 架构视图与外部项目支持**（`689442f`，已推 GitHub）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 验收并合入 V0.3，推送 GitHub `origin/main`
2. 深度扫描 `skill-platform` 真实源码，用 V0.3 画出**多层级可下钻架构 + 前端所有页面/按钮/上传/GitHub 直导/安装指令逐条报错树 + 核心业务决策树**，让用户直接对着画布审查并优化 `skill-platform`
3. 后续迭代 V0.4：Stdio+HTTP 双模 `npx glasspipe`、`init` 规则注入、画布双向人类批注与开源 `README.md`

## 阻塞项
- 无
