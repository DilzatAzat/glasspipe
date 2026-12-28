# Glasspipe 任务看板 (`TASK_BOARD.md`)

- **最后更新时间**：2026-12-28 13:22
- **当前阶段**：**V1.3 入口生态（第一阶段底座 + 第二阶段开放插件包与 IDE `.vsix` 扩展）已全部验收合入 `main` 并同步 GitHub**
- **仓库**：`https://github.com/DilzatAzat/glasspipe`（`main`）
- **新会话必读**：[docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) · [docs/CONTRACT.md](docs/CONTRACT.md)

## 当前状态
- [x] **V1.3 第一阶段（单端口守护进程 + 多标签页隔离 + 全局 CLI）**：
  - `server/` 单端口常驻底座（`127.0.0.1:3100`、`httpPolicy`、`staticWeb`、`daemon` IPC `control.sock`、schema 2 注册表、按项目 WS/MCP/Watcher/Session 隔离）；`web/` URL `/?project=<id>` 隔离与流序号守卫；`cli/` `glasspipe` / `status` / `stop` / `mcp` / `setup` 与离线发行包。
- [x] **V1.3 第二阶段（AI 客户端开放插件包 + IDE 通用扩展 `.vsix`）**：
  - **开放插件包（`v13-plugins`）**：`scripts/build-plugins.mjs`（含 `--check` 漂移/软硬链/原子预检/semver 校验）、`.agents/plugins/marketplace.json`、`.claude-plugin/marketplace.json`、`plugins/{codex,claude,antigravity}/glasspipe/`（统一源自 `skills/glasspipe/SKILL.md` + `glasspipe mcp` stdio + `.gitattributes` LF 固定）与 `scripts/test-plugins.mjs` 三端官方 validator 及隔离安装验收。
  - **IDE 通用扩展（`v13-vscode`）**：`web/src/transport.ts` 宿主安全桥接（IDE 只读模式 + 源码跳行 + Chromium 114 `AbortSignal.any` 降级 + 离线本地订阅 + 310px 窄栏适配）与 `extensions/vscode/`（VS Code `^1.85.0` / Cursor 通用，不可信/远程/虚拟工作区边界、多根 `pinned → active → ambiguous`、nonce CSP 侧边栏、白名单代理桥接与首帧超时、独立 `pathGuard` 路径守卫、`esbuild` + `vsce` 打包 `glasspipe-1.3.0.vsix`）。
- [x] **全量回归与真机验收结果**：
  - `npm run check:plugins && npm run test:plugins`：**全通过**（Claude `--strict` / `--profile directory` / 隔离安装闭环、Codex 隔离安装闭环、Antigravity `--strict`、Git index 100644、25 项漂移负测）；
  - `npm run test:vscode`（空产物单命令全流程）：**66/66 通过**，产出 `glasspipe-1.3.0.vsix`（11 文件 / 146.21 KB），真机 `code --install-extension` 隔离安装验证通过（`glasspipe.glasspipe@1.3.0`）；
  - 全栈回归 `npm run test:v13`：**284/284 通过**；7 项禁词扫描 `web/src` / `web/dist` / `cli/dist/web` / `extensions/vscode/media/web` 全为 **0**。

## 下一步待办（按优先级）
1. **实机交互冒烟与分发准备（按需）**：
   - 在真实 VS Code / Cursor 桌面窗口加载 `glasspipe-1.3.0.vsix` 实测单根、多根、未信任、远程窗口交互；
   - 如需公开发布：配置 npm 发行包、VS Code Marketplace / Open VSX 凭据，并为 Claude 插件目录补充 512–2048px PNG 图标（对外发布前需人工确认）。
2. **中后期演进（见 `PRODUCT_VISION.md` §4）**：
   - MCP Apps（`ui://`）对话窗内嵌交互白盒图；团队内网只读分享页；
   - 低优技术债：Windows named pipe IPC 与跨平台 opener 实机验证、下个大版本移除已标记 `Deprecation` 的旧路由/工具。

## 有效约束
- 绝不在被观测业务仓库写入 `.pipeline/`；宏观主界面零原始命令噪音；界面零 7 项内部工程术语（`锚点`/`处待核对`/`定位失效`/`扫描发现`/`分支续接`/`任务包`/`存为备忘`）。
- 三端协作全部走 `tmux-agents` MCP，并行改动用 `git_worktree`，收尾及时 `remove` + `prune`。

## 里程碑摘要
- **V1.3**：单端口常驻守护进程 + 多标签页隔离 + 全局 CLI + 三端开放插件包 + VS Code/Cursor `.vsix` 扩展（`test:plugins` 全绿 + `test:vscode` 66/66 + `test:v13` 284/284 + 真机 VS Code VSIX 安装通过）。
- **V1.2.2**：前后端架构去重、证据驱动宏观精准度、1440/1280 首屏与 UI 视觉精修（594/594 + 24/24）。
- **V1.2.1**（`5a35a3c`）：宏观工作白盒 + 按模块干涉当前工作 + 移除前端历史项目硬编码（480/480）。
- **V1.1**（`fdd3d00`）：双维度切换（`用户全流程` + `系统架构`）、状态机卡片语义、抽屉「黑盒透视」时间轴。
