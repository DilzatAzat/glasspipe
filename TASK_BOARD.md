# TASK_BOARD — Glasspipe (agent-pipeline-board)

- **最后更新时间**：2026-12-25 11:44
- **当前阶段**：V0.2 项目架构视图与 Agent 实时接管已上线并同步 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（公开仓库，每次里程碑合入 `main` 后自动 `git push origin main` 同步）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 无（V0.2 已合入 `main`、通过真实浏览器 E2E 验收并正在本地 `http://localhost:5173` 运行供体验）

## 已完成里程碑
- [x] **V0.2 架构视图与外部项目支持**（`T-1225-01` + `T-1225-02`）：
  - `server/` + `start.sh`：扩展 `layer` / `module_path` / `current_task` / `description` / `project_name`，按 `layer` 自动分列布局，升级为双架构种子画布（`Live Architecture` + `Ref: RAG Agent System`），支持 `./start.sh /path/to/other-project` 服务任意外部项目
  - `web/`：新增架构分层泳道（`Architecture.tsx`）、模块源码路径与 Agent 实时接管施工条（无 Agent 接管时安静呈现模块本身）、右侧抽屉拆分为「模块架构定义」与「Agent 实时接手动态」双分区
- [x] **GitHub 建仓与同步**：创建公开仓库 `DilzatAzat/glasspipe` 并推送 `main`
- [x] **V0.1 MVP**（`6655cba`）：基础 MCP Streamable HTTP 5 工具 + WS 广播 + React Flow 画布 + 一键启动脚本

## 下一步待办（按优先级）
1. 基于 V0.2 真实体验反馈，迭代 **V0.3 开源跨客户端适配**：
   - `npx glasspipe mcp`（Stdio → Local HTTP 桥接）与 `npx glasspipe init`（一键注入 Claude Code / Codex / Cursor / Windsurf 规则）
   - 画布双向协作：节点拖拽位置写回 + 人类批注（`human_notes`）让 Agent 通过 `get_pipeline_context` 读回
   - 完善开源仓库 `README.md`（架构图、接入指南、MIT License）
2. 可选增强：通用 Git 文件变更感知 + 可插拔 `tmux` Adapter

## 阻塞项
- 无

## 有效约束
- **核心定位**：Glasspipe 是服务于其他项目的实时架构透视镜；节点 = 项目架构模块，Agent = 附着在模块上的动态施工接管态
- **GitHub 持续同步**：每次阶段性功能合入 `main` 后必须同步推送 `origin/main`
- **数据文件优先级**：`PIPELINE_DATA_FILE` > `PIPELINE_PROJECT_DIR` / `./start.sh [dir]` > 仓库根目录 `.pipeline/boards.json`
