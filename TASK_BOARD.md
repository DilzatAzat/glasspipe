# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-27 22:50
- **当前阶段**：**V1.3 入口生态第一阶段进行中**（§7 契约已冻结，并行推进 `v13-server` + `v13-web`，随后推进 `v13-cli`）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前状态
- [x] **V1.3 §7 契约冻结**：已将单端口守护进程、多标签页 `/?project=<id>` 隔离、按目录自动挂载、MCP/WS 隔离与全局 CLI `glasspipe` / `glasspipe setup` 规范冻结写入 `docs/CONTRACT.md` §7。
- [ ] **Wave 1 并行实施**：
  - `v13-server`（Claude Code · `T-1227-37`）：单端口守护进程 + 静态托管 + `httpPolicy` + `daemon.ts` IPC + `projectRegistry` / 多项目隔离 + WS/MCP/watcher/sessions 隔离 + `legacy` 兼容层。
  - `v13-web`（Codex · `T-1227-38`）：`projectRoute.ts` + `transport.ts` + `useBoards.ts` URL 路由与流序号隔离 + Vite 代理 + 多标签页切换与接入文案升级。
- [ ] **Wave 2 并行实施**：全局 CLI `glasspipe`（ensure/status/stop/mcp + 离线发布打包）与 `glasspipe setup`（四客户端安全写入/回滚）+ `SKILL.md` / `README.md` 同步。
- [ ] **双路交叉审查 & 实机验收**：594/594 legacy 回归 + `test:v13` 全套自动化 + Playwright 单端口多标签页双分辨率实机截图验收 + 同步 GitHub。

## 下一步待办（按优先级）
1. **完成 V1.3 第一阶段并合入 `main` 推送 GitHub**（单端口守护进程 + 多标签页隔离 + 全局 CLI `glasspipe` / `glasspipe setup`）。
2. **V1.3 第二阶段**：AI 客户端开放插件包（Codex / Claude Code / Antigravity）+ IDE 通用扩展（`.vsix` · Cursor / VS Code）。
3. **低优技术债（可穿插处理）**：
   - `T-1227-28` 遗留 P2-3..P2-5（Windows 原生路径函数、字素截断、阶段合并口径）与 Codex JSONL 专项单测；
   - `T-1227-29` 遗留 P2-5/P2-6（运行列表共用时钟、4 个历史无样式 class 清理）；
   - 下个大版本移除已标记 `Deprecation` 的旧路由/工具。

## 有效约束
- 不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.2.2**：前后端架构去重、证据驱动宏观精准度、1440/1280 首屏与 UI 视觉精修（594/594 后端测试 + 24/24 实机视觉断言）。
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
