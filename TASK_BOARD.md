# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-30 15:25
- **当前阶段**：**V1.6 原生 MCP 实时同步闭环、全端漂移可视化与开箱 SOP 已合入 `main` 并完成本机实装**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`，领先 `origin/main` 16 个提交，待按需推送）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做 / 下一步待办（按优先级）
1. **重启 AI 客户端并实机体验实时同步闭环**：本机已完成 `glasspipe setup --yes`（Codex / Claude Code / Antigravity 三端 MCP + Skill + Hooks 均已 `ok`，回执 `ac09d2f0-5d75-4761-9648-21ef6ded4e2b`）。重启客户端生效（Codex 首次启动时若弹出 hooks 审查提示，批准 `glasspipe` 的 `Stop` / `UserPromptSubmit`），在 Glasspipe 或 AuditBot 仓库实测「改代码 → Stop 钩子触发同步画板」与「画板留 `REQ` → 下轮对话送达 AI」。
2. **按需推送 GitHub / 对外分发**：确认后执行 `git push origin main`（含 V1.5 + V1.6）；按需发布 npm 包、VS Code `.vsix` 与插件目录（对外发布前需人工确认）。
3. **后续迭代与低优技术债**：
   - 向原生 IDE / ADE 插件推演（`docs/ADAPTER_SPEC.md`）；
   - Windows named pipe 与真实 Chromium 114 实机验证；
   - 全库禁词历史基线清理（将 `docs/CONTRACT.md`、`docs/PRODUCT_VISION.md` 与测试负测夹具中的 71 处规则定义/样本改为转义形式）；
   - P2-2 可选优化：Node 路径升级后为 `glasspipe setup` 增加过期启动器修复引导。

## 有效约束
- **纯看板 + 原生 MCP 模型闭环**：不额外要求 LLM API Key，绝不在被观测仓库写入 `.pipeline/`；复用用户客户端模型通过 MCP 双向同步（代码变 → Stop 钩子提示同步画板；画板提要求 → Prompt 钩子按用户当轮意图送达 AI）。
- **零侵入与安全红线**：`glasspipe setup` 仅改用户级配置，保留现有 Hook/注释，冲突不覆盖，全部支持 `--undo`；Hook 全程 fail-open、未建图仓库快速放行、防死循环；产品源码、文档与构建产物 7 项禁词严格为 0。
- **README 同步规则**：功能定型同步更新 6 语 README、`docs/guides/` 与三端插件包，平实工程表达、零 AI 套话。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.6 · 原生 MCP 实时同步闭环、全端漂移可视化与开箱 SOP**（`a56b656`，2026-12-30）：`delete_board` MCP 工具 + `?refresh=1` 并发合并；三端双向 Hook（`Stop` 漂移同步 + `UserPromptSubmit`/`PreInvocation` 待办送达）；`glasspipe setup` 默认装齐 MCP+Skill+Hooks 与精确 `--undo`；`glasspipe drift` / `glasspipe doctor`；TUI（含 Git 页与窄屏）+ Web / IDE 侧边栏（310px 适配）/ MCP App 全端漂移可视化与失败降级；三端插件包 + 中英 `live-sync` 教程 + 6 语 3 步开箱 SOP。双线交叉审查并收口全部 P0/P1/P2，11 套测试全绿（`test:live-sync` 80/80、`test:v13` 284/284、`test:vscode` 83/83、`test:tui` 31/31、`test:tui-canvas` 13 组、`test:tui-git` 21 组、`test:git-ops` 218 项、`test:mcp-app` 7+31、`test:plugins` 39/39），已重装本机全局 CLI 并实装三端配置。
- **V1.5 · TUI 可视化 Git 工作台与模块文件树**（`e702756`，2026-12-29）：项目隔离 Git 读写 API + TUI `[4 Git]` + `f` 视觉文件树 + 架构卡 `✎N/●N` 热力标记，全套测试全绿。
- **V1.4 + 6 语 README**（2026-12-29）：终端 2D TUI + VS Code/Cursor `.vsix` 侧边栏 + MCP Apps `ui://glasspipe/viewer` 单文件内嵌 + 6 语主页与图文教程。
- **V1.3**（`f3cad03`）：单进程守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包。
