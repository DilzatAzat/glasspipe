<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.svg">
  <img alt="Glasspipe — 把黑盒软件与黑盒 AI Agent 变成透明玻璃管" src="docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](README.md) &nbsp;|&nbsp; **简体中文**

<br />

[![Release](https://img.shields.io/badge/版本-V1.4-2056C9?style=flat-square)](docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](cli/package.json)
[![Protocol](https://img.shields.io/badge/协议-MCP_%2B_MCP_Apps_(ui%3A%2F%2F)-7145B4?style=flat-square)](docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![Zero Repo Pollution](https://img.shields.io/badge/业务仓污染-零写入-087254?style=flat-square)](#为什么需要-glasspipe)
[![Zero LLM Lock-in](https://img.shields.io/badge/额外_API_Key-无需配置-16283C?style=flat-square)](#为什么需要-glasspipe)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#实机效果预览">实机预览</a> ·
  <a href="#为什么需要-glasspipe">为什么用 Glasspipe</a> ·
  <a href="#零浏览器原生内嵌入口">三大原生入口</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#接入你的-ai-工具">接入 AI</a> ·
  <a href="#四种高频日常用法">四种用法</a> ·
  <a href="#mcp-与接口参考">MCP &amp; 接口</a>
</p>

</div>

---

**Glasspipe（透明管道）** 是一款本地优先、紧跟真实代码的轻量白盒伴侣，把**陌生软件黑盒**与**AI Agent 运行黑盒**变成透明玻璃管——直接嵌入你正在干活的界面里（**终端 2D TUI**、**VS Code / Cursor 侧边栏**、**AI 对话窗内嵌 MCP Apps `ui://`**），无需额外切出独立浏览器窗口。

- **3 分钟看懂陌生项目**：从用户第一个真实动作出发，一路展开每个页面、成功结果与每一种报错，透视幕后经过的每一步，直达对应源码行。
- **动工前先画框架蓝图**：和 AI 一起先画出「规划中」虚线模块与分支流程，确认满意后再编码，每落地一块自动点亮连上真实代码。
- **指哪打哪改代码 + 看 `git diff` 验收**：点中图上任意节点或某一条报错写一句要求，Claude Code / Codex / Cursor 领走执行并回报，当场对照统一 `git diff` 点「确认通过」或「还要再改」。
- **宏观工作白盒透明可干涉**：自动把本机 Claude Code / Codex 会话与自定义 Harness 运行聚合为横向宏观阶段与受影响的业务模块（绝不把终端流水账照搬上屏），支持按模块直接干涉。

---

<h2 id="实机效果预览">实机效果预览</h2>

### 1. 终端原生 2D 框线画布 TUI（`glasspipe tui` · Ghostty / tmux）
全宽 2D 框线画布直接常驻在你的终端窗格里：支持 SGR 鼠标单击选中、双击下钻、滚轮平移，以及居中浮层看详情、看源码（`v`）、审 `git diff`（`g`）、提修改要求（`r`）与全局搜索（`/`），全程不离开终端。

<p align="center">
  <img src="docs/assets/preview-tui.png" alt="Glasspipe 终端 2D TUI 实机渲染效果" width="100%" />
</p>

### 2. 三大联动白盒视图（IDE 侧边栏 · MCP Apps 对话窗 · 本地网页）

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>① 用户全流程与报错分支树</strong><br />
      <sub>从用户本能起点出发逐级展开分支树，清晰标注状态语义（回到起点 / 原地生效 / 静默忽略）、旁路守卫边与每条真实报错对应的源码位置。</sub>
      <br /><br />
      <img src="docs/assets/preview-journey.png" alt="Glasspipe 用户全流程分支树与报错分支" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>② 系统架构全景图</strong><br />
      <sub>左到右分层正交架构图，清晰呈现客户端、网关、核心服务与存储协作关系；支持 <code>+N</code> 下钻子流程、规划蓝图与 AI 改动高亮。</sub>
      <br /><br />
      <img src="docs/assets/preview-arch.png" alt="Glasspipe 系统架构左到右正交图" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>③ 宏观工作白盒（Agent / Harness 运行透明大屏）</strong><br />
      <sub>底层命令与工具调用自动聚合为可读的宏观阶段（<code>调研 → 改造 → 验证</code>）、一句话结论与受影响业务模块，支持一键「干涉此模块」；原始步骤明细默认折叠不喧宾夺主。</sub>
      <br /><br />
      <img src="docs/assets/preview-work.png" alt="Glasspipe 宏观工作白盒阶段轨与涉及模块" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="为什么需要-glasspipe">为什么需要 Glasspipe？</h2>

| 没有 Glasspipe（黑盒状态） | 用上 Glasspipe（透明玻璃管） |
|---|---|
| 静态文档和手绘架构图写完一周就和代码脱节 | 每张卡片绑定真实文件、符号与报错原文，代码变了自动感知过期 |
| 接手陌生仓库靠全局 grep 盲猜入口、跳转与报错出处 | 打开**用户全流程**或按 `⌘K` / `/` 粘贴报错原文，一秒定位分支与代码行 |
| AI 跑任务时终端狂刷几百行日志，不知道改到了哪块业务 | **工作白盒**自动提炼宏观阶段 + 受影响中文业务模块，一眼看清还能按模块干涉 |
| 审 AI 改动只能对着零散 diff 脑补影响了哪些用户流程 | 改动分支在图上直接亮起，点开就是统一 `git diff`，一键确认通过或打回重改 |
| 很多可视化工具往项目里塞配置文件，还要额外配大模型 Key | **零业务仓污染**（数据隔离存在 `~/.glasspipe/`），**零额外 API Key**（直接借力你本机已有 AI） |

### 四条底层设计红线
1. **绝不污染被观测业务仓库**：绝不在目标仓库写入 `.pipeline/` 或任何生成文件；所有画布、修改队列与运行记录按项目隔离存在 `~/.glasspipe/projects/<project_id>/`。
2. **本机沙箱与自动脱敏**：仅绑定本机回环地址（`127.0.0.1`），源码与 `git diff` 严格限制在项目目录内并拦截 `..`、逃逸软链、`.env*`、`.pem`、`.key` 等敏感文件；运行记录落盘前自动脱敏。
3. **零大模型强绑定**：服务端自身无需额外配置 API Key，通过通用静态代码线索 + 真实源码保鲜校验 + 标准 MCP 协议适配任意仓库与任意 AI 工具。
4. **零独立浏览器依赖**：深度寄生在你每天干活的终端、IDE 侧边栏与 AI 对话窗中（本地网页仅作可选兜底入口）。

---

<h2 id="零浏览器原生内嵌入口">零浏览器原生内嵌入口</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/surfaces-light.svg">
  <img alt="Glasspipe 架构：1 套本机单端口守护进程 + 3 类零浏览器原生内嵌入口" src="docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| 原生入口 | 适用人群与场景 | 核心能力 | 启动 / 安装方式 |
|---|---|---|---|
| **终端 2D TUI** | Ghostty / tmux / 命令行重度用户（Claude Code、Codex CLI） | 100% 宽度 2D 框线画布、SGR 鼠标点击与滚轮、`d` 黑盒透视、`v` 源码、`g` diff、`r` 提要求、`a`/`x` 审批、`/` 搜索 | `glasspipe tui` |
| **IDE 全闭环侧边栏** | VS Code（`^1.85`）与 Cursor | 自动跟随工作区与多根选择、源码一键跳行到编辑器、侧边栏内一站完成提要求、干涉模块、审 `git diff` 与重新扫描 | `extensions/vscode/glasspipe-1.3.0.vsix` |
| **AI 对话窗内嵌（`ui://`）** | 支持 MCP Apps 的图形化客户端（Claude Desktop、Cursor、VS Code Chat） | 遵循官方 `io.modelcontextprotocol/ui`（`2026-01-26`）规范，单文件零外链 `text/html;profile=mcp-app`，支持深浅主题与「发回对话」`ui/message` | MCP 工具 `show_glasspipe` |
| **三端开放插件包** | 无需厂商商务审批的自助插件生态 | 统一基于 `skills/glasspipe/SKILL.md` 与 `glasspipe mcp`，零钩子、不自动下载二进制 | `.agents/plugins/` · `.claude-plugin/` · `plugins/` |
| **本地网页版** *（可选）* | 大屏浏览或多项目多标签页并排对比 | 多标签页 `/?project=<id>` 严格隔离、`⌘K` 全局搜索、运行回放 | `glasspipe` |

---

<h2 id="快速开始">快速开始</h2>

**环境要求**：Node.js `20.19+`（或 `22.12+`）与 Git。

### 1. 构建并安装全局 `glasspipe` CLI
```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

### 2. 在任意项目中启动
```bash
cd /path/to/your/project

glasspipe tui                      # 直接在当前终端打开实时 2D 框线画布 TUI
glasspipe tui --once               # 输出单帧静态快照并退出（适合脚本与非 TTY）
glasspipe                          # 可选：在浏览器打开 http://127.0.0.1:3100/?project=<id>
glasspipe status                   # 查看常驻守护进程状态（不唤醒服务）
glasspipe stop                     # 优雅停止多项目共享的本机守护进程
```

> **推荐搭配 — tmux 4 窗格协作布局**：左侧上方放主控 Agent（65%）、左下放 `glasspipe tui`（35%，直接替代传统 `lazygit` 窗格），右侧上下各 50% 放 Claude Code 与 Codex；需要看全屏大图时在窗格内按 `Ctrl-b z` 一键放大/还原。

---

<h2 id="接入你的-ai-工具">接入你的 AI 工具</h2>

### 方式 A — 一键安全配置（`glasspipe setup`）
自动探测本机已安装客户端，**仅写入用户级配置**（绝不修改业务仓库，保留 JSONC/TOML 注释与格式，内容一致不重复写，遇到冲突绝不强行覆盖，且支持 `--undo` 安全回滚）。

```bash
glasspipe setup --dry-run                       # 先预览探测结果与变更计划
glasspipe setup                                 # 确认后写入用户级 MCP 与 Skill
glasspipe setup --client codex,claude,cursor,agy
glasspipe setup --undo /path/to/receipt.json    # 按回执安全撤销未改动过的条目
```

| AI 客户端 | 用户级 MCP 配置 | Skill 所在目录 |
|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` |
| **Claude Desktop / 其他 MCP Apps 宿主** | 配置 stdio 命令 `glasspipe`，参数 `["mcp"]` | 原生支持 `show_glasspipe` 与 `ui://glasspipe/viewer` |

### 方式 B — 三端开放插件包
*（同一客户端在 `glasspipe setup` 与插件包中任选其一即可，避免重复注册 `glasspipe` MCP。）*

- **Codex**：
  ```bash
  codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
  codex plugin add glasspipe@glasspipe-tools
  ```
- **Claude Code**：
  ```bash
  claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
  claude plugin install glasspipe@glasspipe-tools
  ```
- **Antigravity**：从 `plugins/antigravity/glasspipe/` 安装（支持 `agy plugin validate --strict ./plugins/antigravity/glasspipe` 严格校验）。

### 方式 C — VS Code / Cursor 侧边栏扩展（`.vsix`）
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor 用户：cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="四种高频日常用法">四种高频日常用法</h2>

### ① 接手陌生项目，3 分钟看清用户流程、架构与每一种报错
在任意已接入的 AI 对话里说一句：
> **「用 Glasspipe 画出这个项目的整体框架和核心流程」**

AI 通过 `get_cold_start_context` 一次性拿到项目入口与报错原文，自动绘制「用户全流程」与「系统架构」并调用 `check_drift` 自检对齐代码。在支持 MCP Apps 的图形化客户端中，直接说：
> **「用 Glasspipe 展示当前项目地图」** → 在对话窗里原地渲染可交互架构图！

### ② 新项目 / 新功能动工前，先和 AI 一起画框架蓝图
> **「我想在 Glasspipe 先梳理一下我们要做的「飞书审批机器人」框架和分支流程，先画蓝图暂不写代码」**

AI 会先澄清起点、成功结果与异常分支，用虚线「规划中」卡片画出完整蓝图。你在图上审阅调整，拍板后再写代码——每实现一块，对应卡片自动点亮并关联到真实源码。

### ③ 指着图让 AI 改代码，当场看着 `git diff` 验收
1. 在 **TUI（按 `r`）**、**IDE 侧边栏**、**MCP Apps 对话窗**或**网页**中点中某个步骤或单条报错。
2. 写下自然语言修改要求并点击「标记给 AI」（在 MCP Apps 中还可一键「发回对话」）。
3. 告诉任意 AI **「处理我在地图标的那处」**（或调用 `/glasspipe:glasspipe_next`）。
4. AI 原子领取请求（`REQ-01`）、严格按限定范围改代码并更新地图后回报；图上对应位置亮起待确认标记，点开即看统一 `git diff`，一键「确认通过」（`a`）或「还要再改」（`x`）。

### ④ 实时看懂 AI 与自动化 Harness 正在做什么（工作白盒）
- **本机 Claude Code / Codex CLI**：零配置自动读取本机会话记录，按宏观阶段（`调研 → 改造 → 验证`）与受影响业务模块呈现。
- **自有 E2E / 评测 / CI 流水线**：支持 MCP 工具（`start_run` → `record_span` → `finish_run`）或本机 HTTP 上报：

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

<h2 id="mcp-与接口参考">MCP 与接口参考</h2>

<details>
<summary><strong>MCP 资源、提示词与工具完整清单（点击展开）</strong></summary>

<br />

| 类型 | 名称 | 用途 |
|---|---|---|
| **UI 资源** | `ui://glasspipe/viewer` | 单文件自包含 MCP Apps 交互视图（`text/html;profile=mcp-app`，零外部网络请求） |
| **Prompt** | `map_project` | 引导 AI 为已有仓库绘制用户全流程与系统架构 |
| **Prompt** | `design_blueprint` | 引导 AI 在写代码前先绘制「规划中」框架蓝图 |
| **Prompt** | `glasspipe_next` | 领取、执行、同步地图并回报下一条待处理修改要求 |
| **Tool（UI）** | `show_glasspipe` | 触发对话窗原生内嵌视图（`_meta.ui.resourceUri`），纯文本客户端自动降级为精简摘要与回环链接 |
| **Tool** | `resolve_project` | 按工作区绝对路径注册/解析独立 `project_id` 与访问链接 |
| **Tool** | `get_cold_start_context` | 一次调用获取包结构、入口、报错原文与未覆盖热点文件 |
| **Tool** | `sync_pipeline` / `upsert_nodes` | 整板写入或按 id 增量更新画布、状态语义与黑盒透视步骤 |
| **Tool** | `check_drift` / `get_pipeline_context` | 检查卡片与真实源码的一致性，或读取完整上下文 |
| **Tool** | `list_requests` / `claim_request` / `complete_request` | 跨客户端修改队列：查看、原子领取与回报验收 |
| **Tool** | `start_run` / `record_span` / `finish_run` / `list_runs` | 工作白盒：上报或查询 Harness 运行轨迹 |
| **Tool（仅 App）** | `glasspipe_app_read` / `glasspipe_app_mutate` | 专供 `ui://glasspipe/viewer` 沙箱调用的白名单读写桥接工具（`visibility: ["app"]`） |

</details>

<details>
<summary><strong>常用环境变量与本机接口说明（点击展开）</strong></summary>

<br />

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Web、REST、WebSocket 与 MCP 共用的本机回环端口 |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 独立状态目录（地图、请求队列、运行记录、安装回执） |
| `PIPELINE_WATCH` | `1` | 设为 `0` 可关闭本地文件变更与 AI 会话监测 |
| `GLASSPIPE_DEV_ORIGINS` | *（空）* | 开发期显式允许的前端来源（如 `http://localhost:5173`，拒绝通配符） |

守护进程模式下所有项目接口均显式携带 `?project_id=<编码后编号>`（如 `GET /api/boards`、`GET /api/search`、`GET /api/file`、`GET /api/diff`、`POST /api/requests`、`WS /ws?project_id=<id>`）。完整协议详见 [docs/CONTRACT.md](docs/CONTRACT.md)。

</details>

---

## 本地开发与全量测试

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project       # 本地开发启动
npm run build:release                  # 构建 server + web + cli + 单文件 MCP App 视图
npm run test:mcp-app                   # MCP Apps 服务端/代理 (7/7) + 客端桥接 (31/31)
npm run test:tui-canvas                # 终端 2D 框线画布引擎 (11/11)
npm run test:tui                       # 终端 TUI + PTY + SGR 鼠标 + 真实服务集成 (30/30)
npm run test:vscode                    # IDE 扩展桥接、路径沙箱与 VSIX 验收 (83/83)
npm run test:plugins                   # Codex / Claude Code / Antigravity 三端插件校验
npm run test:v13                       # 单端口守护进程隔离、CLI 与 setup 全套 (284/284)
```

### 仓库目录结构
```text
glasspipe/
├── server/              # 单端口本机守护进程（REST、WS、MCP、ui:// MCP Apps、代码感知与保鲜）
├── cli/                 # 全局 CLI（glasspipe、tui、setup、mcp stdio 代理、2D TUI 画布引擎）
├── web/                 # React/XYFlow 界面（浏览器、IDE 侧边栏桥接、MCP Apps postMessage 客端）
├── extensions/vscode/   # VS Code / Cursor 通用 .vsix 侧边栏扩展
├── plugins/             # 已提交的三端开放插件包（Codex、Claude Code、Antigravity）
├── skills/glasspipe/    # 单一事实来源 SKILL.md 协作指南
└── docs/                # PRODUCT_VISION.md、CONTRACT.md 与 README 视觉资产
```

## 更多文档
- **[产品定调与演进路线图](docs/PRODUCT_VISION.md)** — 核心定位、三大白盒支柱与长期设计红线。
- **[完整接口契约](docs/CONTRACT.md)** — V1.0 至 V1.4 全部 REST / WS / MCP / TUI / IDE 桥接 / MCP Apps `ui://` 规范。
- **[AI 协作 Skill](skills/glasspipe/SKILL.md)** — AI 如何为陌生仓库建图、画蓝图与领取修改单。

---

<div align="center">
  <sub>让代码与 AI 的运行过程一目了然——就在你每天写代码的地方。</sub>
</div>
