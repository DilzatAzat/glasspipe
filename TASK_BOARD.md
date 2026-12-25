# TASK_BOARD — agent-pipeline-board (Glasspipe)

- **最后更新时间**：2026-12-25 11:25
- **当前阶段**：V0.2 架构视图与 Agent 实时接管升级
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1225-01`（Claude Code / `feat/v02-server`）：升级 `server/` 与 `start.sh`（支持 `layer`/`module_path`/`current_task`、`layer` 分层布局、真实多模块架构种子画布、目标外部项目路径 `./start.sh [project_dir]`）
- [ ] `T-1225-02`（Codex / `feat/v02-web`）：升级 `web/`（项目架构分层画布、模块卡片突出代码路径与 Agent 实时接管施工条、抽屉拆分「模块架构定义」与「Agent 接手动态」、顶栏显示目标项目名）

## 已完成里程碑
- [x] V0.1 MVP（`6655cba`）：完成 `server/` + `web/` + `start.sh` 基础全链路与真实浏览器 E2E 验收

## 下一步待办（按优先级）
1. 验收并合入 `feat/v02-server` 与 `feat/v02-web`，重启本地服务在浏览器热查看效果
2. 规划 V0.3 开源适配（Stdio+HTTP 双模 MCP、`glasspipe init` 规则分发、画布双向批注）

## 阻塞项
- 无

## 有效约束
- Glasspipe 是服务于其他项目的架构雷达，节点必须是「项目架构模块」，Agent 是附着在模块上的动态施工状态
- 保持 V0.1 字段向后兼容（所有新增字段均可选）
