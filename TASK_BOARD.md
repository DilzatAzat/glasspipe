# TASK_BOARD — Glasspipe

- **最后更新时间**：2026-12-26 19:45
- **当前定位**：锚定真实源码的可下钻项目行为地图 + 人与 AI 共用的上下文与交接层（不做执行引擎、不做 Jira 式任务完成度看板、不做无锚点静态图）
- **当前阶段**：V0.6 核心重构（一等项目隔离、行级防腐 `CodeAnchor`、按边驱动条件分支视图、全局搜索与零 LLM 冷启动）已完成验收并推送 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 无（V0.6 已通过全栈构建、125 项服务端回归测试、46 项前端断言与真实 Chrome 跨三仓端到端验收，`http://localhost:5173` 在线运行中）

## 下一步待办（按优先级）
1. **基于 V0.6 真实多项目日常使用持续打磨细节**：
   - 在 `EdgeKind` 中视需要补充显式 `guard` 旁路边类型替代标题关键词启发式分组
   - 为离线已注册项目在 `ProjectSummary` 中补充 `is_offline` 状态展示
2. **V0.7 双通道 MCP 租约交接与开源即插即用分发**：
   - 带 30 分钟无活动自动回收租约的多客户端 MCP `Intent (open → claimed → review → done)` 领单与回写工具
   - `npx glasspipe`（Stdio/HTTP 双模 MCP 桥接 + 一键注入 Claude Code / Codex / Cursor 规则）与开源 `README.md`

## 已完成里程碑摘要
- [x] **V0.6 核心定位重构与工程闭环（`T-1226-01` ~ `T-1226-07`）**：
  - **多项目隔离与热切换**：`~/.glasspipe` 外置无侵入存储、左上角项目下拉热切换与接入本地路径、独立只读 `demo` 保护、并发请求固定项目上下文与 `409` 防串仓、`skill-platform`（40 节点）与 `AuditBot`（34 节点）分仓 100% 源码解析（`0 missing`）
  - **行级 `CodeAnchor` 与零 LLM 防腐化**：`GET /api/file` 突破 400 行截断直跳大文件目标行窗口、同文件多处命中与跨分支共享引用影响提醒、批量 Git 漂移检测（`ok / stale / missing / unverified`）与人工核对 `POST .../verify`、局部增量修图 `upsert_nodes` 与 `check_drift` MCP 工具
  - **按 `edges` 驱动的条件分支工作面与冷启动**：移除四态假工单状态灯与全项目 Agent 猜测兜底；统一三栏工作面按 `board.edges` 展示并列条件分叉、汇合与旁路保护；`⌘K` 全局搜报错/事件秒跳分支；零 LLM 去注释冷启动扫描真实路由、飞书事件、MCP 工具与报错字面量；精准范围短任务包交接
- [x] **三端定位与架构深度会商**（`T-1225-09` ~ `T-1225-12`）
- [x] **V0.1 ~ V0.5 基础迭代**（`6655cba` → `6fa9668`）

## 阻塞项
- 无

## 有效约束
- **无侵入与防串仓**：外部无 `.pipeline/boards.json` 的仓库统一存于 `~/.glasspipe/projects/<id>/`（带 `meta.json` 归属校验），绝不在外部仓库写未跟踪文件，绝不把内置示例写进真实项目
- **证据驱动**：常态不画绿灯；纯 `Read`、无文件 `Bash` 与闲置进程不点亮模块；源码 `missing` 或只读 `demo` 禁止伪造代码改造指令
