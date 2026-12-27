# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 18:12
- **当前阶段**：V1.2.1 宏观工作白盒已上线并推送 GitHub（三大白盒支柱全部完成且零命令行噪音）；下一步启动 V1.3 入口生态
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **核心定位与路线图（新会话必读）**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · 接口契约：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 等待用户验收 V1.2.1 宏观工作白盒实机效果（`http://localhost:5173`，已支持实时捕获 `skill-platform` / `AuditBot` / `glasspipe` 的宏观模块工作与一键模块干涉）。

## 下一步待办（按优先级）
1. 基于 Codex 已完成的 **V1.3 入口生态技术方案**（`/tmp/agent-reports/glasspipe/T-1227-17.md`）启动开发：单端口常驻守护进程（`3100` 静态托管前端）+ 多标签页 URL 项目隔离 + 全局 CLI `glasspipe` / `glasspipe setup` + Codex/Claude 插件清单 + Cursor/VS Code `.vsix` 扩展骨架。
2. 将 AuditBot 真实 E2E 执行器接入 `/api/runs` 埋点，实现运行中实时宏观进度播报。

## 有效约束
- 宏观主界面绝不裸露 `exec_command` / `git show` / `sed` 等原始终端指令，底层执行明细默认折叠收起。
- 不在被观测业务仓库内写入 `.pipeline/` 或任何未跟踪文件；界面零 7 项内部工程术语。
- 保持 V0.6 / V1.0 / V1.1 / V1.2 / V1.2.1 全部接口兼容（480/480 测试全绿）。

## 里程碑摘要
- **V1.2.1**：宏观工作白盒与按模块干涉（横向宏观阶段管线、`touched_modules` 自动匹配、`干涉此模块 →` 跳图并聚焦抽屉指令框、主图实时宏观施工条、底层明细默认折叠、移除前端历史项目硬编码）；480/480 集成断言全通。
- **V1.2**（`66651f3`）：`RunStore`、REST/MCP/WS 运行态上报、脱敏与本机会话采集底座；Codex 产出 V1.3 入口方案 `T-1227-17`。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
