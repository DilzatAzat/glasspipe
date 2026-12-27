# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 16:58
- **当前阶段**：V1.2 Harness 运行态白盒冲刺（静态双维度 + 运行态工具调用轨迹叠加 + 本机 AI 会话自动捕获）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **核心定位与路线图（新会话必读）**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · 接口契约：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1227-11`（Claude · `v12-server`）：后端 `RunStore`、REST `/api/runs*`、MCP `start_run / record_span / finish_run / list_runs`、本机 Claude/Codex 会话自动合成运行轨迹、Demo 运行示例与集成测试。
- [ ] `T-1227-12`（并行子代理 · `v12-web`）：顶部三视图切换（`用户全流程 | 系统架构 | 运行白盒`）、`HarnessView` 透明工具调用时间轴、地图运行轨迹高亮叠加及抽屉「本次运行实录」。

## 下一步待办（按优先级）
1. 交叉审查 `v12-server` 与 `v12-web`，收敛合并至 `main` 并通过全量构建与 4 套集成测试。
2. 往 `AuditBot` 与 `skill-platform` 接入真实运行态轨迹并做 1440×900 实机 Chrome 截图验收，推送 GitHub。
3. V1.3 入口生态打包：单端口守护进程 + 全局 CLI `glasspipe` + Codex/Claude 插件包 + Cursor/VS Code `.vsix` 扩展。

## 有效约束
- 不在被观测业务仓库内写入 `.pipeline/` 或任何未跟踪文件（全部状态存 `~/.glasspipe/projects/<id>/`）。
- 所有运行载荷入库/广播前必须走 `redact()` 脱敏，严禁泄露 Token/密钥。
- 界面严禁出现内部工程术语（`锚点`、`处待核对`、`定位失效`、`扫描发现`、`分支续接`、`任务包`、`存为备忘`）。

## 里程碑摘要
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴；308/308 集成断言全通。
- **V1.0**（`97ddf63`）：全屏正交系统地图、`+N` 渐进式分支树、`planned` 蓝图、跨客户端 `AiRequest` 队列 + `git diff` 验收闭环。
