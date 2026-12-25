# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 16:42
- **当前阶段**：V0.5 结构穿透双视图 + 源码直读 + 看着框架指挥 AI + 实时 Agent 工具流直播已上线并同步 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 无（V0.5 已合入 `main`、推送 GitHub，正在完成真实端到端截图复核并保持 `http://localhost:5173` 在线供体验）

## 已完成里程碑
- [x] **V0.5 完整工程闭环（`T-1225-07` + `T-1225-08`）**：
  - `server/`：新增 Claude Code & Codex 实时 JSONL 会话工具流解析器 `sessions.ts`（捕获 `Read/Edit/Write/Bash` 与 `exec_command/apply_patch`，90s 直播态 `is_live`、秘密脱敏、命中节点设 `is_actively_touched`）；新增安全只读源码/目录 API `GET /api/file`（`files.ts`）；新增 `human_notes` CRUD REST（`POST/PATCH/DELETE`）与 `sync_pipeline` 防冲掉保护 + MCP `get_pipeline_context` 同步返回
  - `web/`：全新默认「**结构穿透（Miller Columns）**」多栏并排阅读视图（零缩放、零截断标题、按层轻分组、上下游关联胶囊一键跳转）+ 顶部一键切「**拓扑连线**」双视图；内置 `CodePreview` 源码与目录直读浏览器；内置 `AiCommandBox` 批注管理与一键复制结构化 AI 改造指令；`LiveStream` 实时工具流脉冲直播条与全祖先冒泡
- [x] **V0.4 可读性改版 + 通用本地感知器**（`4b6591d`）
- [x] **V0.3 无限下钻与行为树**（`6d7d314`）
- [x] **V0.2 架构视图与外部项目**（`689442f`）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 基于 V0.5 真实使用手感微调细节
2. 规划 **V0.6 开源即插即用分发**：
   - `npx glasspipe mcp`（Stdio → Local HTTP 自动拉起桥接）+ `npx glasspipe init`（一键注入 Claude Code / Codex / Cursor / Windsurf 规则）
   - 界面内一键切换本机任意项目目录（自动切 watcher + `GET /api/file` 根目录）
   - 开源 `README.md`（配清晰功能截图、接入指南、MIT License）

## 阻塞项
- 无

## 有效约束
- **核心闭环**：看清结构（结构穿透 + 拓扑双视图）→ 定位真实源码（内置只读预览）→ 看着框架指挥 AI（批注 + 精准指令）→ 实时直播 Agent 施工（JSONL 工具流 + Git + MCP 三源合一）
- **GitHub 持续同步**：每次里程碑合入 `main` 后自动同步推送 `origin/main`
