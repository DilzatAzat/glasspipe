# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 16:18
- **当前阶段**：V0.5 结构穿透双视图 + 源码直读 + 看着框架指挥 AI + 实时 Agent 工具流直播
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1225-07`（Claude Code / `feat/v05-server`）：升级 `server/`（Claude Code & Codex 实时 JSONL 工具流直播感知、安全只读 `GET /api/file` 文件与目录预览、节点 `human_notes` CRUD REST + MCP 同步与 WS 广播）
- [ ] `T-1225-08`（Codex / `feat/v05-web`）：升级 `web/`（默认「结构穿透」多栏视图 + 一键切「拓扑连线」双视图、内置模块源码直读浏览器、节点优化批注 + 一键复制精准 AI 改造指令、实时 Agent 工具调用直播条与高亮）

## 已完成里程碑
- [x] **V0.4 可读性改版 + 通用本地感知器**（`4b6591d`，已推 GitHub）
- [x] **V0.3 无限下钻与行为树**（`6d7d314`）
- [x] **V0.2 架构视图与外部项目**（`689442f`）
- [x] **V0.1 MVP**（`6655cba`）

## 下一步待办（按优先级）
1. 合入 V0.5 并推送 GitHub `origin/main`
2. 现场实测：用 `glasspipe` 自身或 `skill-platform` / `AuditBot` 真机验证**实时工具流直播亮灯** + **结构穿透零截断阅读** + **点击模块直读源码** + **写批注一键生成 AI 改造指令**
3. 后续 V0.6：`npx glasspipe mcp`（Stdio+HTTP 双模）、`glasspipe init` 一键接入、页面内切换本地项目、开源 `README.md`

## 阻塞项
- 无
