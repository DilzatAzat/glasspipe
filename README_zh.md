<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.svg">
  <img alt="Glasspipe — 看懂项目怎么跑，指着图让 AI 改，对照 diff 验收" src="docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](README.md) &nbsp;|&nbsp; **简体中文** &nbsp;|&nbsp; [繁體中文](docs/i18n/README.zh-TW.md) &nbsp;|&nbsp; [日本語](docs/i18n/README.ja.md) &nbsp;|&nbsp; [한국어](docs/i18n/README.ko.md) &nbsp;|&nbsp; [Español](docs/i18n/README.es.md)

<br />

[![版本](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#实机截图">实机截图</a> ·
  <a href="#运行方式">运行方式</a> ·
  <a href="#安装">安装</a> ·
  <a href="#接入-ai-客户端">接入 AI</a> ·
  <a href="#常见用法">常见用法</a> ·
  <a href="#接口参考">接口参考</a> ·
  <a href="#本地开发">本地开发</a>
</p>

</div>

---

Glasspipe 给代码库维护一张跟着源码走的交互地图：用户从入口到每一种报错怎么走、各模块之间怎么调用、AI 正在改哪一块代码，每张卡片都连着真实代码行。

Glasspipe 以**插件和客户端**的方式直接装进你正在用的开发环境里：VS Code / Cursor 侧边栏扩展、Claude / Codex / Antigravity 的 MCP 插件，以及终端里的 `glasspipe tui`。不需要另开浏览器，也不用额外配大模型 API Key；它对业务仓库只读，数据隔离存在 `~/.glasspipe/`，不会往你的项目目录写入任何文件。

---

<h2 id="快速开始">快速开始：三步装好，自带实时同步</h2>

```bash
# 1. 安装 CLI（需要 Node.js 20.19+ 和 Git）
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. 给 AI 客户端装好 MCP + Skill + 实时同步钩子，然后重启客户端
glasspipe setup

# 3. 在项目里确认全部接通，再打开看板
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

三步完成后，看板和代码就双向连上了（钩子支持 Codex CLI、Claude Code 和 Antigravity；Cursor 只装 MCP + Skill）：
- **代码变了 → 看板自动更新。** AI 一轮回复结束、第一次出现新的漂移时，`Stop` 钩子会让同一个 AI 先调用 `check_drift` 把这些卡片改对，再结束这一轮。它只核对源码、更新看板，不改业务代码。
- **对着看板提要求 → AI 能看到。** 你在卡片上提的修改要求（`REQ-01`）会作为参考附加到你的下一条消息里。AI 仍按你的话做事，只有你明确要求时（例如「处理 REQ-01」）才会领取。

`glasspipe doctor` 检查的是配置；实时同步还需要服务在运行、项目已建图、客户端已连接，Codex 首次启动时还要批准新钩子。各个入口都会标出对不上的卡片（`源码缺失` / `源码已变`），`glasspipe drift` 会列出它们。从旧版升级请先运行 `glasspipe setup --dry-run`。完整说明见 **[实时同步教程](docs/guides/zh/live-sync.md)**。

---

<h2 id="实机截图">实机截图</h2>

### 1. 在 VS Code / Cursor 里（左侧边栏 `.vsix`）
装好插件后直接常驻在左侧活动栏，紧贴代码编辑区。点开任意节点就能看说明、影响行号与代码预览，点 **「在编辑器打开」** 直接跳到右侧对应源码行，提修改要求和审 `git diff` 也都在侧边栏里完成。

<p align="center">
  <img src="docs/assets/preview-vscode.png" alt="Glasspipe 在 VS Code / Cursor 左侧边栏中点选节点并直达右侧源码行" width="100%" />
</p>

### 2. 在 Claude / AI 对话窗里（MCP Apps `ui://`）
在支持 MCP Apps 的图形客户端（Claude Desktop、Cursor、VS Code Chat）里，直接让 AI 调用 `show_glasspipe`，对话消息里就会原地嵌出一张可交互地图：自动跟随宿主深色/浅色主题，点选任意节点还能按 **「发回对话」** 把修改要求直接送回输入框。

<p align="center">
  <img src="docs/assets/preview-claude-chat.png" alt="Glasspipe 通过 MCP Apps 直接内嵌在 Claude / AI 对话窗中运行" width="100%" />
</p>

### 3. 在终端里（`glasspipe tui`）
直接在 Ghostty 或 tmux 窗格里显示 2D 框线架构图、用户流程和运行进度。支持鼠标单击选中、双击下钻、滚轮平移，以及方向键选卡片、按 `v` 看源码、按 `g` 看 `git diff`、按 `r` 提交修改要求、按 `/` 搜索。

<p align="center">
  <img src="docs/assets/preview-tui.png" alt="Glasspipe 终端 2D TUI 在 tmux 中的实机效果" width="100%" />
</p>

### 三张联动视图（完整画布细节）

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>用户全流程与报错分支</strong><br />
      <sub>从用户的真实起点逐级展开，每一种成功结果、报错提示、旁路条件都对应到源码行。</sub>
      <br /><br />
      <img src="docs/assets/preview-journey.png" alt="用户全流程分支树与报错分支" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>系统架构</strong><br />
      <sub>按层从左到右排列模块与调用关系，点 <code>+N</code> 可继续下钻内部流程，也支持先画规划中的虚线卡片。</sub>
      <br /><br />
      <img src="docs/assets/preview-arch.png" alt="系统架构正交模块图" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>工作白盒（Agent 与脚本运行记录）</strong><br />
      <sub>把零散的终端命令和工具调用聚合成可读的阶段（调研、改造、验证）与受影响模块，原始明细默认收起，需要排查时再展开。</sub>
      <br /><br />
      <img src="docs/assets/preview-work.png" alt="工作白盒阶段轨与涉及模块" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="运行方式">运行方式</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/surfaces-light.svg">
  <img alt="Glasspipe 引擎连接终端 TUI、VS Code 与 Cursor 侧边栏及 MCP Apps 对话窗" src="docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| 使用界面 | 适合谁 | 能做什么 | 打开方式 |
|---|---|---|---|
| **终端 TUI** | 习惯在 tmux / Ghostty 里用 Claude Code、Codex CLI | 看 2D 架构图/流程图/工作进度，鼠标与方向键导航，看源码（`v`）和 `git diff`（`g`），提要求（`r`），验收通过或退回（`a`/`x`），搜索（`/`） | `glasspipe tui` |
| **IDE 侧边栏** | VS Code（`^1.85`）、Cursor 用户 | 自动跟随工作区或切换多根目录，点代码引用直接跳到编辑器对应行，在侧边栏内提要求、看 diff 验收、重新扫描 | 安装 `extensions/vscode/glasspipe-1.3.0.vsix` |
| **AI 对话窗（`ui://`）** | Claude Desktop、Cursor、VS Code Chat 等支持 MCP Apps 的客户端 | 在对话窗内原地渲染 `ui://glasspipe/viewer`（`text/html;profile=mcp-app`），随宿主切换明暗主题，支持点「发回对话」（`ui/message`），沙箱内不发起外部网络请求 | 调用 MCP 工具 `show_glasspipe` |
| **浏览器** *（可选）* | 想大屏浏览，或并排对比多个项目 | 每个标签页按 `/?project=<id>` 隔离，支持 `⌘K` 全局搜索和运行回放 | `glasspipe` |

### 分场景详细教程
- **[实时同步：三步开箱](docs/guides/zh/live-sync.md)** — `glasspipe setup` → `glasspipe doctor`、改完代码自动更新看板、看板上的要求自动送到 AI，以及排障（`--no-hooks`、`--undo`、`glasspipe drift`）。
- **[终端 2D TUI 与 tmux 4 窗格教程](docs/guides/zh/terminal-tui.md)** — 启动参数、鼠标与完整快捷键、`Ctrl-b z` 全屏放大与排查。
- **[VS Code / Cursor 侧边栏教程](docs/guides/zh/ide-sidebar.md)** — `.vsix` 安装、多根工作区切换、点代码跳行与侧边栏审 diff。
- **[AI 对话窗内嵌教程（MCP Apps · `ui://`）](docs/guides/zh/mcp-apps.md)** — `show_glasspipe` 唤出地图、明暗主题、「发回对话」与沙箱边界。
- **[接入 AI 客户端教程](docs/guides/zh/ai-clients.md)** — `glasspipe setup` 与 `--undo`、Codex / Claude Code / Antigravity 插件包与 Claude Desktop 手动配置。
- **[四种日常工作流实操教程](docs/guides/zh/workflows.md)** — 接手陌生仓库建图、动工前画蓝图、指哪打哪改代码审 diff、工作白盒与自定义脚本上报。

### 几个硬边界
- **不往业务仓库写文件**：所有画布、修改请求和运行记录都按项目存在 `~/.glasspipe/projects/<id>/`，不会产生 `.pipeline/`。
- **源码读取带沙箱**：源码预览和 `git diff` 严格限制在项目根目录内，拦截 `..`、逃逸软链、`.env*`、`.pem`、`.key`；运行日志中的密钥在落盘前会先打码。
- **不额外要 API Key**：Glasspipe 本身不调用外部大模型，只直接从代码里提取入口和报错线索，画图与改代码都通过 MCP 复用你已经在用的 AI 客户端。

---

<h2 id="安装">安装</h2>

需要 Node.js `20.19+`（或 `22.12+`）和 Git。

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

安装完成后，在任意项目目录里运行：

```bash
cd /path/to/your/project

glasspipe tui           # 在当前终端打开实时 2D 画布 TUI
glasspipe tui --once    # 输出一帧静态画面后退出（适合脚本或非 TTY）
glasspipe               # 可选：在浏览器打开
glasspipe doctor        # 检查后台服务、AI 客户端和当前项目的看板
glasspipe drift         # 列出和源码对不上的卡片
glasspipe status        # 查看运行状态
glasspipe stop          # 停止共享后台进程
```

如果你在 tmux 里搭配多个命令行 AI 一起干活，推荐直接用 4 窗格：左上主控（65% 高）、左下常驻 `glasspipe tui`（35% 高），右侧上下平分给 Claude Code 和 Codex（各 50% 高）。想看大图时在 TUI 窗格里按 `Ctrl-b z` 放大，看完再按一次还原。

---

<h2 id="接入-ai-客户端">接入 AI 客户端</h2>

### 方式一：`glasspipe setup`（推荐）
`glasspipe setup` 会自动检测已安装的 AI 客户端，装好 MCP 服务、Skill 和实时同步钩子，只改**用户级配置文件**，不会动你的项目目录。它会保留 JSONC / TOML 原有注释和格式以及已有的钩子，内容一致不重复写，遇到冲突会停下来提示而不是覆盖，写完后还会生成回执文件方便用 `--undo` 撤销。装完重启客户端，再运行 `glasspipe doctor`。

```bash
glasspipe setup --dry-run                       # 先预览将要修改的文件
# 任选一种：
glasspipe setup                                 #   MCP + Skill + 实时同步钩子（默认）
glasspipe setup --no-hooks                      #   只装 MCP 与 Skill（不会删除已装的钩子）
# 可选：
glasspipe setup --client codex,claude,cursor,agy  # 只配置部分客户端
glasspipe setup --undo /path/to/receipt.json    # 按回执撤销未手动改过的内容
glasspipe doctor                                # 检查后台服务、各客户端和当前项目的看板
```

| 客户端 | 用户级 MCP 配置 | Skill 目录 | 实时同步钩子 |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop 等** | 添加 stdio 命令 `glasspipe`，参数 `["mcp"]` | 支持 `show_glasspipe` 与 `ui://glasspipe/viewer` | — |

### 方式二：插件市场安装
*（同一个客户端在 `glasspipe setup` 和插件包里选一种即可，避免重复注册。）*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

**Antigravity** 可从 `plugins/antigravity/glasspipe/` 安装（支持 `agy plugin validate --strict ./plugins/antigravity/glasspipe` 校验）。

### 方式三：VS Code / Cursor 扩展（`.vsix`）
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor：cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="常见用法">常见用法</h2>

### 接手陌生项目，先看清主流程和报错
在接好 Glasspipe 的 AI 对话里说一句：
> 「用 Glasspipe 画出这个项目的整体框架和核心流程」

AI 会先调 `get_cold_start_context` 拿到入口文件和报错原文（不用全仓盲搜），画出「用户全流程」和「系统架构」两张图，再跑 `check_drift` 核对每张卡的代码位置。在支持 MCP Apps 的客户端里，直接说「用 Glasspipe 展示当前项目地图」就会在对话里展开交互图。

### 写代码前先画蓝图
> 「先用 Glasspipe 梳理一下要做的 [功能 X] 模块和异常分支，先画图暂不写代码」

AI 会用虚线「规划中」卡片把模块和分支画出来。你们先对着图改设计，定下来再动手；每写完一块代码并关联上去，对应的卡片就会自动变成正式卡片。

### 指着某条分支让 AI 改，对照 diff 验收
1. 在 TUI（按 `r`）、IDE 侧边栏、MCP Apps 或浏览器里选中某个步骤，或某一条具体报错。
2. 写清楚想怎么改，提交到队列（在 MCP Apps 里也可以直接点「发回对话」）。
3. 告诉任意连着 Glasspipe 的 AI：「处理我在地图标的那处」（或用 `/glasspipe:glasspipe_next`）。
4. AI 领取请求（`REQ-01`），按指定范围改完代码并同步更新地图。回到卡片上点开统一 `git diff`，确认没问题按 `a` 通过，不满意按 `x` 退回。

### 查看 AI 运行过程或接入自己的测试脚本
**Claude Code** 和 **Codex CLI** 的运行记录会自动采集，聚合成阶段和受影响模块，不用额外配置。如果你想把自己的 E2E 或自动化脚本也接进来，可以用 MCP（`start_run` / `record_span` / `finish_run`）或直接发 HTTP 请求：

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"导入链路回归"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"验证 404 拦截","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="接口参考">接口参考</h2>

<details>
<summary><strong>MCP 资源、提示词与工具</strong></summary>

<br />

| 类型 | 名称 | 用途 |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | 单文件自包含的 MCP Apps 交互视图（`text/html;profile=mcp-app`） |
| Prompt | `map_project` | 为已有代码库绘制用户全流程与系统架构 |
| Prompt | `design_blueprint` | 写代码前先画规划中的蓝图 |
| Prompt | `glasspipe_next` | 领取、执行、更新地图并回报下一条修改请求 |
| Tool | `show_glasspipe` | 在对话窗打开内嵌视图（`_meta.ui.resourceUri`），纯文本客户端回退为精简摘要 |
| Tool | `resolve_project` | 根据工作区绝对路径解析 `project_id` 和回环链接 |
| Tool | `get_cold_start_context` | 一次返回包结构、入口、报错原文和未覆盖的热点文件 |
| Tool | `sync_pipeline` / `upsert_nodes` | 整板写入或按 id 增量更新画布、状态和幕后步骤 |
| Tool | `check_drift` / `get_pipeline_context` | 核对卡片是否落后于代码，或读取完整节点上下文 |
| Tool | `delete_board` | 删除不再需要的画板，并清理指向它的链接 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 查看、原子领取并回报地图上标记的修改要求 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 上报或查询 Harness 运行记录 |
| Tool（仅 App） | `glasspipe_app_read` / `glasspipe_app_mutate` | 供 `ui://glasspipe/viewer` 沙箱调用的白名单读写工具（`visibility: ["app"]`） |

</details>

<details>
<summary><strong>环境变量与本机 HTTP / WebSocket 接口</strong></summary>

<br />

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Web、REST、WebSocket 与 MCP 共用的本机端口 |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 地图、请求队列、运行记录和 setup 回执的存放目录 |
| `PIPELINE_WATCH` | `1` | 设为 `0` 关闭文件变更和本地会话监测 |
| `GLASSPIPE_DEV_ORIGINS` | *（空）* | 开发时显式允许的前端来源（如 `http://localhost:5173`，不接受通配符） |

守护进程模式下，项目接口统一带 `?project_id=<编码后的编号>`（如 `GET /api/boards`、`GET /api/search`、`GET /api/file`、`GET /api/diff`、`POST /api/requests`、`WS /ws?project_id=<id>`）。完整定义见 [docs/CONTRACT.md](docs/CONTRACT.md)。

</details>

---

<h2 id="本地开发">本地开发</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # 本地开发模式
npm run build:release              # 构建 server、web、cli 和单文件 MCP App 视图
npm run test:mcp-app               # MCP Apps 服务端/代理 (7) + 客端桥接 (31)
npm run test:tui-canvas            # 终端 2D 框线画布引擎 (13)
npm run test:tui                   # 终端 TUI、PTY、SGR 鼠标与实时服务测试 (31)
npm run test:vscode                # VS Code / Cursor 扩展桥接与 VSIX 测试 (83)
npm run test:plugins               # Codex、Claude Code、Antigravity 插件校验
npm run test:v13                   # 后台服务隔离、CLI 与 setup 全套测试 (284)
npm run test:live-sync             # 实时同步钩子、setup、drift 与 doctor 测试 (63)
```

```text
glasspipe/
├── server/              # 本机后台服务（REST、WS、MCP、ui:// MCP Apps、代码扫描）
├── cli/                 # 命令行工具（glasspipe、tui、setup、mcp stdio 代理、2D TUI）
├── web/                 # React/XYFlow 前端（浏览器、IDE 侧边栏桥接、MCP App 客端）
├── extensions/vscode/   # VS Code / Cursor 侧边栏扩展（.vsix）
├── plugins/             # Codex、Claude Code、Antigravity 插件包
├── skills/glasspipe/    # 给 AI 用的 SKILL.md 工作流说明
└── docs/                # PRODUCT_VISION.md、CONTRACT.md 与 README 配图
```

### 相关文档与协议
- [产品定位与路线图](docs/PRODUCT_VISION.md)
- [接口契约](docs/CONTRACT.md)
- [Agent Skill 说明](skills/glasspipe/SKILL.md)
- [实时同步教程](docs/guides/zh/live-sync.md)
- 协议：MIT
