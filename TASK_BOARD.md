# TASK_BOARD — Glasspipe

- **最后更新时间**：2026-12-26 18:25
- **当前定位**：锚定真实源码的可下钻项目行为地图 + 人与 AI 共用的上下文与交接层（不做执行引擎、不做 Jira 式任务完成度看板、不做无锚点静态图）
- **当前阶段**：V0.6 核心重构开发中（P0 多项目隔离与行级防腐锚点 + P1 按边驱动条件分支视图、全局搜索与零 LLM 冷启动 + 精准无摩擦交接）
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- **Leader**：写入 V0.6 接口契约 [docs/CONTRACT.md](docs/CONTRACT.md)，创建隔离 worktree 并派发双端并行开发：
  - **T-1226-01（Claude Code / `v06-server`）**：多项目注册与热切换器、结构化 `CodeAnchor` 行号定位与共享引用解析、零 LLM 漂移检测（`ok/stale/missing`）与人工核对 API、第 0 层零 LLM 入口与报错字面量扫描器、`GET /api/search` 全局搜索、`upsert_nodes` / `check_drift` MCP 工具、严格证据信号分级
  - **T-1226-02（Codex / `v06-web`）**：移除四态假工单状态灯与顶栏冗余计数；项目切换器 + `⌘K` 全局搜报错/事件直达；统一三栏工作面（左骨架 + 中间按 `board.edges` 展开的条件分支路线与冷启动发现页 + 右侧点击报错直跳源码行号、共享引用提醒与精准短任务包交接/待核对验收）

## 下一步待办（按优先级）
1. **交叉审查（T-1226-03 / T-1226-04）**：Codex 审 `v06-server`，Claude Code 审 `v06-web`，收敛契约与边界问题
2. **合入验收与真实仓库数据迁移**：将 `skill-platform` 与 `tripo-developer-platform-audit` 拆入各自独立项目存储并补齐 100% 可解析 `CodeAnchor`，在真实 Chrome 完成跨仓切换、行号直跳、并行分支阅读、冷启动扫描端到端验收并推送 `origin/main`
3. **下一阶段（V0.7 分发与租约闭环）**：Stdio/HTTP 双模 `npx glasspipe` 分发 + 带租约过期回收的多客户端 MCP `Intent` 领单协议

## 已完成里程碑摘要
- [x] **三端定位与架构深度会商（`T-1225-09` ~ `T-1225-12`）**：确立「源码锚定行为地图」定位与 P0→P1→P2 路线
- [x] **V0.1 ~ V0.5 基础迭代**（`6655cba` → `6fa9668`）：MCP/WS 服务、行为树下钻、本地 Git/JSONL 感知、源码只读预览

## 阻塞项
- 无

## 有效约束
- **严禁串仓与冒名种子**：内置示例仅作为独立只读 `demo` 项目，外部未初始化项目存储于 `~/.glasspipe/projects/<id>/`（若仓库自身无 `.pipeline/boards.json`），不污染外部仓库工作区
- **证据驱动**：正常模块不画绿灯；闲置进程、纯 `Read` 与无文件 `Bash` 不点亮模块；源码 `missing` 或只读 `demo` 禁止生成伪造改造指令
