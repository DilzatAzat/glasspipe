# TASK_BOARD — agent-pipeline-board

- **最后更新时间**：2026-12-24 19:00
- **当前阶段**：MVP 并行开发（Phase 1）
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- [ ] `T-1224-01`（Claude Code / `feat/server`）：实现 `server/`（MCP Streamable HTTP + WebSocket 广播 + `.pipeline/boards.json` 内存锁持久化 + 一键启动脚本）
- [ ] `T-1224-02`（Codex / `feat/web`）：实现 `web/`（React Flow 实时画布 + 多画布 Top Tabs + 点击下钻右侧详情抽屉 + WS 自动重连）

## 下一步待办（按优先级）
1. 验收 `server/` 与 `web/`，合并 worktree 分支至 `main` 并清理 worktree
2. 端到端实测：一键启动服务、通过 MCP 调用全部 5 个工具、验证 WebSocket 毫秒级广播与前端画布渲染
3. 交付启动命令与 MCP 客户端连接配置

## 阻塞项
- 无

## 有效约束
- 后端端口 `3100`（HTTP + `/mcp` + `/ws`），前端端口 `5173`
- 数据持久化到 `.pipeline/boards.json`（内存锁 + 原子写，不引入数据库）
- 5 个 MCP 工具均支持 `board_id`（默认 `"live"`）
