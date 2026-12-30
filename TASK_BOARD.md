# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-30 20:52
- **当前阶段**：**V1.6.1 TUI 顶栏 `1-2-3-4` 排序与 Lazygit 风格多面板 `[4 Git]` 已合入 `main` 并完成本机实装**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`，领先 `origin/main` 23 个提交，待按需推送）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做 / 下一步待办（按优先级）
1. **实机体验新版 TUI 与实时同步闭环**：在左下窗格重开 `glasspipe tui` 即可体验新版 `[1 工作白盒] [2 用户全流程] [3 系统架构] [4 Git]` 排序与 Lazygit 风格多面板 `[4 Git]` 工作台；重启 AI 客户端后可在已建图仓库实测 V1.6 双向实时同步钩子（Codex 首次启动时批准 `glasspipe` 钩子审查提示）。
2. **按需推送 GitHub / 对外分发**：确认后执行 `git push origin main`（含 V1.5 + V1.6 + V1.6.1）；按需发布 npm 包、VS Code `.vsix` 与插件目录（对外发布前需人工确认）。
3. **后续迭代与低优技术债**：
   - 向原生 IDE / ADE 插件推演（`docs/ADAPTER_SPEC.md`）；
   - Windows named pipe 与真实 Chromium 114 实机验证；
   - 服务端 `finishDiff` 统计口径与 TUI `richDiff` 状态机解析对齐；
   - 全库禁词历史基线清理（将 `docs/CONTRACT.md`、`docs/PRODUCT_VISION.md` 与测试负测夹具中的规则定义/样本改为转义形式）；
   - P2-2 可选优化：Node 路径升级后为 `glasspipe setup` 增加过期启动器修复引导。

## 有效约束
- **纯看板 + 原生 MCP 模型闭环**：不额外要求 LLM API Key，绝不在被观测仓库写入 `.pipeline/`；复用用户客户端模型通过 MCP 双向同步（代码变 → Stop 钩子提示同步画板；画板提要求 → Prompt 钩子按用户当轮意图送达 AI）。
- **零侵入与安全红线**：`glasspipe setup` 仅改用户级配置，保留现有 Hook/注释，冲突不覆盖，全部支持 `--undo`；Hook 全程 fail-open、未建图仓库快速放行、防死循环；产品源码、文档与构建产物 7 项禁词严格为 0。
- **README 同步规则**：功能定型同步更新 6 语 README、`docs/guides/` 与三端插件包，平实工程表达、零 AI 套话。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.6.1 · TUI 顶栏 `1-2-3-4` 排序与 Lazygit 风格 `[4 Git]` 多面板工作台**（`6626e8f`，2026-12-30）：顶栏严格 `[1 工作白盒] [2 用户全流程] [3 系统架构] [4 Git ...]` 排序与单调窄屏降级；`[4 Git]` 并发加载并同屏圆角堆叠「状态 / 文件·变更 / `[b]` 本地分支 / `[l]` 提交历史」+ 右侧通高富彩色 Diff（暗红/暗绿整行底色 + 亮红/亮绿行内词级高亮 + 金色文件头 + 0.5ms 级 120KB 超长混合行缓存）；跨面板鼠标点击/滚轮与强绑定防误写；历经多轮交叉审查清零全部 P0/P1，11 套测试全绿（`test:tui-git` **47 组**），已重装本机全局 CLI 并实机验收。
- **V1.6 · 原生 MCP 实时同步闭环、全端漂移可视化与开箱 SOP**（`a56b656`，2026-12-30）：`delete_board` + `?refresh=1` 并发合并；三端双向 Hook（`Stop` + `UserPromptSubmit`/`PreInvocation`）；`glasspipe setup` 默认装齐 MCP+Skill+Hooks 与 `--undo`；`glasspipe drift` / `glasspipe doctor`；全端实时漂移可视化与 6 语 3 步开箱 SOP，已实装本机三端。
- **V1.5 · TUI 可视化 Git 工作台与模块文件树**（`e702756`，2026-12-29）：项目隔离 Git 读写 API + TUI `[4 Git]` + `f` 视觉文件树 + 架构卡 `✎N/●N` 热力标记。
- **V1.4 + 6 语 README**（2026-12-29）：终端 2D TUI + VS Code/Cursor `.vsix` 侧边栏 + MCP Apps `ui://glasspipe/viewer` 单文件内嵌 + 6 语主页与图文教程。
- **V1.3**（`f3cad03`）：单进程守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包。
