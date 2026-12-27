# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 17:36
- **当前阶段**：V1.2.1 宏观工作白盒升级（消除底层 CLI 命令流水账，改为横向宏观阶段 + 模块聚合 + 一键从模块干涉当前工作）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **核心定位与路线图（新会话必读）**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · 接口契约：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1227-18`（Claude · `v12-macro-server`）：服务端宏观阶段聚合引擎（`MacroPhase[]`、`TouchedModule[]`、`macro_summary`）、修复 `sessions.ts` 对 `git show <ref>:path` 的路径识别，确保本机 AI 会话与业务 Harness 都产出干净宏观阶段（零原始 shell 噪音）。
- [ ] `T-1227-19`（Codex 6.3 Astra · `v12-macro-web`）：重构 `HarnessView` 为「横向宏观阶段管线 + 涉及模块一键干涉卡片 + 底层明细默认折叠」，并在主地图顶部增加极简宏观施工条与一键聚焦抽屉干涉输入。

## 下一步待办（按优先级）
1. 交叉审查 `v12-macro-server` 与 `v12-macro-web`，合并主干、跑通全量测试并做 1440×900 实机视觉验收，推送 GitHub。
2. 基于 Codex 已完成的 V1.3 方案（`/tmp/agent-reports/glasspipe/T-1227-17.md`）启动 **V1.3 入口生态**：单端口常驻底座 + 多标签页隔离 + 全局 CLI `glasspipe` + Codex/Claude 插件包 + IDE 扩展。

## 有效约束
- 宏观界面绝不裸露 `exec_command` / `git show` / `sed` 等原始终端指令，原始工具调用明细默认折叠收起。
- 不在被观测业务仓库内写入 `.pipeline/` 或任何未跟踪文件；界面零 7 项内部工程术语。

## 里程碑摘要
- **V1.2**（`66651f3`）：`RunStore`、REST/MCP/WS 运行态上报、脱敏与本机会话采集底座（421/421 集成断言全通）；Codex 完成 V1.3 入口技术方案 `T-1227-17`。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
