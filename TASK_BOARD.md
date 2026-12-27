# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 17:23
- **当前阶段**：V1.2 已上线并推送 GitHub（三大白盒支柱全部完成：`用户全流程` + `系统架构` + `运行白盒`）；下一步进入 V1.3 入口生态打包
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **核心定位与路线图（新会话必读）**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · 接口契约：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1227-17`（Codex 6.3 Astra）：产出 V1.3 入口生态技术方案（单端口常驻守护进程 + 多标签页 `/?project=<id>` 并发隔离 + 全局 CLI `glasspipe` / `glasspipe setup` + Codex/Claude 插件清单 + Cursor/VS Code 扩展骨架），报告输出至 `/tmp/agent-reports/glasspipe/T-1227-17.md`。

## 下一步待办（按优先级）
1. 评审并落地 **V1.3 入口生态**：合并单端口托管、多项目 URL 隔离、全局 CLI `glasspipe`、Codex / Claude Code 开放插件包与 Cursor / VS Code `.vsix` 扩展，同时清理前端 `model.ts` 残留旧缩写表。
2. 将 AuditBot 真实 E2E 执行器接入 Glasspipe `/api/runs` 埋点（或 MCP 上报），实现真正在跑任务时的实时透明回放。

## 有效约束
- 不在被观测业务仓库内写入 `.pipeline/` 或任何未跟踪文件（全部状态存 `~/.glasspipe/projects/<id>/`）。
- 所有运行载荷入库/广播前走 `redact()` 脱敏；界面零内部工程术语（`锚点`、`处待核对`、`定位失效`、`扫描发现`、`分支续接`、`任务包`、`存为备忘`）。
- 保持 V0.6 / V1.0 / V1.1 / V1.2 全部接口向后兼容（421/421 集成断言回归全绿）。

## 里程碑摘要
- **V1.2**：Harness 运行态白盒（`RunStore`、REST `/api/runs*`、MCP `start_run/record_span/finish_run/list_runs`、本机 Claude/Codex 会话零埋点自动捕获、三视图切换、`HarnessView` 透明玻璃管时间轴、地图高亮回放与抽屉「本次运行实录」）；421/421 集成断言全通（125+107+76+113）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
- **V1.0**（`97ddf63`）：全屏正交系统地图、`+N` 渐进式分支树、`planned` 蓝图、跨客户端 `AiRequest` 队列 + `git diff` 验收闭环。
