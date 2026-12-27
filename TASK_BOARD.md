# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 14:32
- **当前阶段**：V1.1 双维度白盒全流程升级（`用户全流程` 默认首屏 + `系统架构` 切换 + 状态机语义 + 黑盒变白盒链路透视）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）

## 当前正在做
- [ ] `T-1227-05`（Claude · `v11-server`）：后端与技能契约升级（`BoardDimension`、`StateEffect`、`TraceStep`、搜索索引、Demo 双维度种子、`SKILL.md` / `README.md` 与集成测试）。
- [ ] `T-1227-06`（Codex · `v11-web`）：前端双维度切换（`用户全流程` | `系统架构`）、状态机卡片语义（`↺ 回到首页` / `⟳ 原地生效` / `静默忽略`）、Journey 树可读性与右侧「黑盒透视」白盒链路时间轴。

## 下一步待办（按优先级）
1. 交叉审查 `v11-server` 与 `v11-web`，收敛合并至 `main` 并通过构建与全量集成测试。
2. 用真实的 V1.1 双维度白盒标准重新绘制 `skill-platform`、`tripo-developer-platform-audit`（AuditBot）与 `glasspipe` 自身全流程树 + 系统架构图（含真实源码锚点与幕后白盒链路）。
3. 重启实时服务并做 1440×900 实机 Chrome 截图视觉验收、清理 worktree、推送 GitHub。

## 有效约束
- 不在被观测业务仓库内写入 `.pipeline/` 或任何未跟踪文件（全部状态存 `~/.glasspipe/projects/<id>/`）。
- 界面严禁出现内部工程术语（`锚点`、`处待核对`、`定位失效`、`扫描发现`、`分支续接`、`任务包`、`存为备忘`）。
- 保持 V0.6 / V1.0 全部接口与旧版 `boards.json` 100% 向后兼容。

## 里程碑摘要
- **V1.0**（`97ddf63`）：完成全屏正交系统地图、`+N` 渐进式分支树、`planned` 蓝图节点、跨客户端 `AiRequest` 队列 + `GET /api/diff` 内联验收闭环、双场景团队引导页与 `SKILL.md`（232/232 集成断言通过）。
- **V0.6**（`1fa708c`）：多项目隔离、结构化代码锚点、零 LLM 漂移引擎、行窗口预览与全局搜索。
