# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-29 17:48
- **当前阶段**：**V1.6 原生 MCP 实时同步闭环、全端漂移可视化与 GitHub 开箱 SOP 开发中**（三端并行拆单执行）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做 / 下一步待办（按优先级）
1. **V1.6 Track 1（Codex · `feat/v16-live-sync-core`）**：服务端 `delete_board` MCP 工具 + `/api/boards?refresh=1`；`cli/src/hook.ts`（Claude Code / Codex / Antigravity `Stop` 自动同步画板 + `UserPromptSubmit`/`PreInvocation` 看板待办送达 AI）；升级 `glasspipe setup` 默认装齐 MCP + Skill + 实时同步钩子（支持 `--no-hooks` 与 `--undo`）；新增 `glasspipe drift` / `glasspipe doctor` 与 `npm run test:live-sync`。
2. **V1.6 Track 2（Claude Code · `feat/v16-drift-ui-and-sop`）**：TUI 与 Web/IDE/MCP App 全端实时漂移可视化（`源码缺失` / `源码已变` 卡片与顶栏汇总）；更新 `skills/glasspipe/SKILL.md` 与三端插件包；撰写中英 `docs/guides/live-sync.md` 并同步更新 6 语 README 与教程的标准化开箱 SOP。
3. **交叉审查 → 合并验证 → 本机实装与 AuditBot 同步验收**：Codex 审 Track 2、Claude Code 审 Track 1 → 修复合入 `main` → 全套测试全绿 → 重装本机全局 CLI → 运行 `glasspipe setup` + `glasspipe doctor` 验证实时闭环。
4. **后续迭代**：向原生 IDE / ADE 插件推演（`docs/ADAPTER_SPEC.md`）；按需推送 GitHub / 发布 npm 与插件目录；Windows named pipe 实机验证。

## 有效约束
- **纯看板 + 原生 MCP 模型闭环**：不额外要求 LLM API Key，绝不在被观测仓库写入 `.pipeline/`；复用用户客户端模型通过 MCP 双向同步（代码变 → 自动更新画板；画板提要求 → 自动送达 AI）。
- **零侵入与安全红线**：`glasspipe setup` 仅改用户级配置，保留现有 Hook/注释，冲突不覆盖，全部支持 `--undo`；Hook 全程 fail-open、未建图仓库 0ms 放行、防死循环；全库 7 项禁词为 0。
- **README 同步规则**：功能定型同步更新 6 语 README、`docs/guides/` 与插件包，平实工程表达、零 AI 套话。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.5 · TUI 可视化 Git 工作台与模块文件树**（`e702756`，2026-12-29）：项目隔离 Git 读写 API + TUI `[4 Git]` + `f` 视觉文件树 + 架构卡 `✎N/●N` 热力标记，全套测试全绿。
- **V1.4 + 6 语 README**（2026-12-29）：终端 2D TUI + VS Code/Cursor `.vsix` 侧边栏（83/83）+ MCP Apps `ui://glasspipe/viewer` 单文件内嵌 + 6 语主页与图文教程。
- **V1.3**（`f3cad03`）：单进程守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包。
