# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-29 16:40
- **当前阶段**：**V1.5 TUI 可视化 Git 工作台与模块文件树已合入 `main` 并重装本机全局 CLI**（等待用户实机试用并按体感迭代，随后同步推演至 IDE / MCP Apps 与 6 语 README）
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做 / 下一步待办（按优先级）
1. **用户实机试用 V1.5 TUI 并按体感微调**：在左下窗格运行新版 `glasspipe tui`（`4` Git 工作台 + `f` 模块/目录文件树 + 架构卡脏标记），收集交互与视觉反馈后继续打磨。
2. **同步更新 6 语 README & 教程与截图并推送**：等用户确认 V1.5 TUI 体验定型后，同步补拍新截图、更新 6 语 README 及 `docs/guides/` 并推送 GitHub。
3. **向原生 IDE / ADE 插件推演**：基于 TUI 跑顺的「附着于项目」交互范式，升级 VS Code / Cursor（状态栏入口 + 右侧分屏打开 + 代码↔图双向定位）、升级 MCP Apps `displayModes`（侧边栏展开），并沉淀 `docs/ADAPTER_SPEC.md` 方便社区 PR 适配其他 ADE。
4. **分发与低优技术债**：按需发布 npm / GitHub Release / 插件目录（对外发布前人工确认）；Windows named pipe IPC 实机验证；下个大版本清理 `Deprecation` 旧路由。

## 有效约束
- **附着于项目（1 项目 = 1 Pipeline）**：绝不在被观测仓库写入 `.pipeline/`；全库 7 项禁词为 0；Git 写操作零 shell 拼接、禁 `--force`/`--amend`、路径与软链沙箱校验、推送锁内校验 `expected_branch`/`expected_head`、丢弃与推送须显式二次确认。
- **README 同步规则**：每次产品功能定型升级同步更新 6 语 README（`README.md`、`README_zh.md`、`docs/i18n/README.{zh-TW,ja,ko,es}.md`）、`docs/guides/` 与 `docs/assets/`，平实工程表达、零 AI 套话，不以「本机/127.0.0.1」作主定位。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.5 · TUI 可视化 Git 工作台与模块文件树**（2026-12-29）：服务端 `server/src/gitOps.ts`（5 读 6 写项目隔离安全接口、模块反查、大仓 8MiB 截断降级、写锁内防推送漂移、`GIT_TIMEOUT`/`SENSITIVE_STAGED`）+ TUI `[4 Git]`（按架构模块分组变更 + 右栏实时 Diff + 暂存/提交/丢弃/分支与 worktree/日志/推送）+ `f` 视觉文件树 + 架构卡 `✎N/●N` 热力标记 + 可点击底栏。交叉审查修复 4 项后端 + 9 项 TUI 问题后全绿（`test:git-ops` 11/11 · 218 检查、`test:tui-git` 21/21、`test:tui-canvas` 11/11、`test:tui` 30/30、`test:mcp-app` 全绿、`test:v13` 284/284、禁词 0）。
- **V1.4 Step 1–3 + 6 语 README**（2026-12-29）：终端 2D TUI + `ai` 4 窗格集成 + VS Code/Cursor `.vsix` 侧边栏（83/83）+ MCP Apps `ui://glasspipe/viewer` 单文件内嵌 + 6 语主页与分场景图文教程。
- **V1.3**（`f3cad03`）：单进程守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包。
