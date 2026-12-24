# TASK_BOARD — agent-pipeline-board

- **最后更新时间**：2026-12-24 19:41
- **当前阶段**：MVP 已交付（全链路端到端验证通过）
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 无（MVP 核心功能已全部完成并合入 `main`）

## 已完成里程碑
- [x] `T-1224-01`（Claude Code / `feat/server` → `main`）：完成 `server/`（MCP Streamable HTTP 5 个工具、WebSocket 广播、`.pipeline/boards.json` 内存锁原子持久化、默认 `live` 种子画布与自动拓扑布局）及根目录一键启动脚本 `start.sh`
- [x] `T-1224-02`（Codex / `feat/web` → `main`）：完成 `web/`（React Flow 实时节点画布、多画布 Top Tabs、右侧点击下钻详情抽屉、WS 心跳与指数退避自动重连）
- [x] 全栈联调验收：`./start.sh` 一键拉起前后端，`npm run build` 零报错；真实 Chrome 浏览器端到端实测 MCP 工具调用 → `.pipeline/boards.json` 落盘 → WS 广播 → 浏览器画布与抽屉实时刷新（延迟 ~10ms，0 控制台报错），`Ctrl+C` 完整释放端口

## 下一步待办（按优先级）
1. 按需接入真实项目的 Agent 工作流，通过 MCP 实时同步进度到 `live` 或新建 `ref-xxx` 参考画布
2. 后续可选增强：节点拖拽坐标写回服务端、画布删除/重命名、历史变更时间线

## 阻塞项
- 无

## 有效约束
- 后端默认监听 `127.0.0.1:3100`（`HOST=0.0.0.0` 可开放局域网），同时承载 `/health`、`/api/boards`、`/mcp`、`/ws`
- 前端 Vite 默认监听 `5173`，支持 `VITE_API_URL` / `VITE_WS_URL` 覆盖
- 数据持久化至 `.pipeline/boards.json`（可用 `PIPELINE_DATA_FILE` 覆盖），内存异步锁防并发竞争
