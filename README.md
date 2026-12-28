# Glasspipe

**一张跟着代码走的项目地图：看懂项目怎么运作，指着图让 AI 改，再看着 diff 验收。**

打开项目，先看到「用户全流程」：人从第一个动作开始，会经过哪些页面、得到哪些结果；一键切到「系统架构」，看前后端、存储和云端怎么连起来。点进一步，看到「点了之后会发生什么」：成功走哪条路，每一种报错在哪一行；AI 写了幕后步骤的地方，还能看到它幕后经过了哪几步。在图上点中一处，写一句要求交给 AI；AI 改完会回报，图上对应的地方会亮起来，点开就是 diff。

图上每一张卡都连着真实的代码行。代码变了，Glasspipe 自己知道哪块图过期了，AI 下次改代码时会顺手修好。

---

## 安装与启动（V1.3）

需要 Node.js 20.19+（或 22.12+）和 Git。浏览器最低版本为 Chrome 116+ / Safari 17.4+。从本地发行包安装，文件名按实际下载位置替换：

```bash
npm install -g /path/to/glasspipe-1.3.0.tgz
cd /path/to/your/project
glasspipe                          # 打开当前目录的项目地图
glasspipe "/path/to/another repo"  # 在另一页打开另一个项目
glasspipe status                   # 查看运行状态，不启动服务
```

网页、REST、WebSocket 和 MCP 共用一个本机服务，默认地址 `http://127.0.0.1:3100`。CLI 会按需启动或复用服务，并返回带项目编号的 `/?project=<id>` 链接。左上角切换项目只影响当前标签页；中键或 Cmd/Ctrl 点击可另开一页。需要指定端口时首次启动用 `glasspipe --port 3200`，脚本用 `glasspipe --no-open --json` 获取实际 `url` 和 `project_id`。

地图保存在 `~/.glasspipe/projects/<项目编号>/`，不写入业务仓库。内置示例只读。服务仅供本机使用，不要暴露到公网。`glasspipe stop` 会停止所有标签页共用的服务，关闭单个页面不需要运行它。

## 接上你的 AI

```bash
glasspipe setup --dry-run                     # 先看探测到的客户端和将要修改的文件
glasspipe setup                               # 确认后安装用户级 MCP 和 Skill
# 也可以只配置指定客户端：
glasspipe setup --client codex,claude,cursor,agy
```

配置前先退出相关客户端。setup 只添加缺失的 Glasspipe 配置，不改其他 MCP 服务；内容相同不重复写入。遇到同名自定义配置、旧版 Antigravity 冲突或损坏文件时，先核对计划里列出的文件。`--yes` 只代替确认，不强制覆盖。无交互终端时默认只显示计划；自动化可用 `--yes --json`。成功写入后保留回执路径，用 `glasspipe setup --undo /absolute/path/to/receipt.json` 撤销；后来改过的文件会跳过。

| 客户端 | 用户级 MCP 配置 | Skill 所在目录 |
|---|---|---|
| Codex | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` |
| Claude Code | `~/.claude.json` | `~/.claude/skills/glasspipe/` |
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/`（可复用 Codex 的共享 Skill） |
| Antigravity | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` |

重启客户端，检查工具列表中是否有 `resolve_project`。手动接入时，使用 `glasspipe` 的绝对路径作为 stdio 命令，参数为 `mcp`（即 `glasspipe mcp`）；它会按需唤醒服务。自定义端口可用 `glasspipe mcp --port 3200`，或在客户端环境中设置 `GLASSPIPE_PORT=3200`，命令行参数优先。已有 Streamable HTTP 客户端可继续使用运行中服务的 `/mcp`，固定单个项目可用 `/mcp?project_id=<编码后的编号>`。仅连接服务还不代表已选择项目。

**先确认目录，再操作地图。** AI 第一步调用 `resolve_project({ project_dir: "<工作区绝对路径>" })` 或 `get_cold_start_context({ project_dir: "<工作区绝对路径>" })`，核对返回的目录，保存 `project_id`。此任务的后续工具和提示词都传同一个 `project_id`，不根据当前浏览器标签页猜测。多根工作区先确认目录；目录离线、编号不匹配或写入结果不明时先核对，不自动重发写入。详见 [Skill](skills/glasspipe/SKILL.md)。

## 四种用法

### ① 接手一个项目，3 分钟看清架构和每一种报错

在 AI 对话里说一句：

> 用 Glasspipe 画出这个项目的整体框架和核心流程

AI 会先拿到 Glasspipe 在代码里找到的入口和报错原文，再画两张图，最后自己检查每张卡都对得上代码。你只需要打开网页看图：

- **用户全流程**（默认打开）：从人的第一个动作开始（打开首页、在飞书发消息），一层层展开到每个页面、卡片和最终结果，成功和每一种报错都在图上。点 Logo 回首页、切换深浅色、被安静忽略的消息，会分别标成「回到首页」「原地生效」「静默忽略」。
- **系统架构**（一键切换）：网页端、网关、业务服务、数据库、对象存储、外部服务、部署环境是怎么连起来的。

关键步骤还会列出「幕后经过的几步」：前端发了什么请求、哪个接口处理、查了哪张表、最后用户看到什么。关联了源码的步骤可以点「看代码」直接打开那一行（内置示例只读，不打开源码）。

- 点卡片上的 `+N`，展开它内部的流程。
- 在顶部搜索框粘贴一句用户看到的报错，直接跳到它在流程里的位置和代码行；输入幕后某一步的名字（比如「签名校验」），会跳到包含这一步的节点。

（也可以直接调用 MCP prompt `map_project`；Claude Code 会把它显示成斜杠命令。）

### ② 新项目或新功能动工前，先和 AI 一起画框架蓝图

> 我想在 Glasspipe 先梳理一下我们要做的「飞书审批机器人」框架和分支流程，先画蓝图暂不写代码

AI 会先问你几个问题（谁在用、从哪开始、成功是什么样、会有哪些失败），先画用户全流程，再画系统架构，全部是「规划中」的虚线卡片。你在图上看、调整，满意了再让它开工。每实现一块，那张卡就从「规划中」变成正常的卡片，连上真实代码。

（对应 MCP prompt `design_blueprint`。）

### ③ 指着图让 AI 改代码，看着 diff 验收

1. 在图上点中要改的地方：一条报错，或者整个步骤。
2. 在右侧「想改哪里？」写一句要求，比如「先提示检查仓库地址和分支，不要改权限判断」，点「标记给 AI」。
3. 在任意接了 Glasspipe 的 AI 工具里说「处理我在地图标的那处」（或调用 MCP prompt `glasspipe_next`）。AI 领走这条要求，只改这个范围，改完更新地图并回报。
4. 图上亮起「AI 已改完回报 · 等你确认」。点开看它的说明和 diff，点「确认通过」，或者「还要再改」退回给它。

没接 MCP 时，同一个位置会给出「复制修改要求给 AI」，粘贴到任何 AI 对话里都能用。

### ④ 看 AI 和自动化脚本这次到底做了什么（工作白盒）

切到顶部的「工作白盒」：左边是一次次运行，右边是这次运行的每一步。调用了哪个工具（MCP、接口、命令行、浏览器、大模型、文件、飞书、数据库）、输入输出是什么、为什么走这一步、成功还是重试、花了多久多少钱。点「在图上定位」会回到流程图，把这次运行经过的步骤按顺序点亮。

- **本机的 Claude Code / Codex**：不用做任何配置。Glasspipe 读本机会话记录，自动把它在这个项目里的工具调用排成一条运行记录（只读）。
- **你自己的测试脚本、E2E、流水线**：接了 MCP 的 AI 在 `start_run` → `record_span` → `finish_run` 每一步都传 `project_id`；其他脚本用 HTTP（以下示例使用 Bash 和 jq）：

```bash
set -euo pipefail
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")
RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"AuditBot E2E","title":"导入回归"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /v3/task","title":"提交导入任务","files":["src/routes/github.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' -d '{"status":"ok"}'
```

带上 `files`，这一步会自动关联到代码覆盖这些文件的那张卡片。文字里的密钥、Token 会在保存前打码；每个项目最多保留 30 条运行记录，存在 `~/.glasspipe/projects/<项目>/runs.json`，不写进你的仓库。

---

## 给 AI 用的 MCP 接口

| 类型 | 名称 | 用途 |
|---|---|---|
| Prompt | `map_project` | 为已有代码画架构图和核心流程 |
| Prompt | `design_blueprint` | 动工前画规划中的蓝图 |
| Prompt | `glasspipe_next` | 领取并处理地图上标记的修改 |
| Tool | `resolve_project` | 根据工作区绝对路径取得项目编号和专属链接 |
| Tool | `get_cold_start_context` | 项目入口、报错原文、包结构，免全仓搜索 |
| Tool | `sync_pipeline` / `upsert_nodes` | 整张写入 / 按 id 增量修改画布 |
| Tool | `check_drift` | 哪些卡片和代码对不上了 |
| Tool | `get_pipeline_context` | 读某张图或某个节点的完整上下文 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 地图上标记的修改：查看、领取（同一条只会被一个 AI 领走）、回报 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 工作白盒：上报一次运行的每一步（工具、输入输出、决策原因、耗时、成本），或者读回来 |

项目接口每次都带编码后的项目编号，例如 `GET /api/boards?project_id=<id>`、`GET /api/search?project_id=<id>&q=...`、`POST /api/requests?project_id=<id>`。订阅用 `/ws?project_id=<id>`。完整定义见 [接口契约 §7](docs/CONTRACT.md)。

## 常用设置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3100` | 本机网页、MCP、REST 和 WebSocket 共用端口 |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 地图、修改请求、运行记录及安装回执 |
| `PIPELINE_WATCH` | `1` | 设为 `0` 关闭本地改动和 AI 活动监测 |

如果仓库中已有 `.pipeline/boards.json`，首次迁移仅从中读取并导入用户状态目录，后续修改不写回仓库。

## 零浏览器原生内嵌入口（终端 TUI · IDE 侧边栏 · AI 客户端插件）

无需专门打开独立浏览器窗口，Glasspipe 直接嵌在你正在工作的界面里（浏览器页面仍可作为可选入口）：

- **终端原生 TUI（Ghostty / tmux 方案 A 底部横条 · 2D 框线画布 + 鼠标交互）**：
  ```bash
  glasspipe tui                        # 全宽 2D 框线架构图 / 流程图 / 工作白盒（实时联动）
  glasspipe tui /path/to/repo --once   # 输出单帧快照后退出（适用于脚本或非 TTY）
  # 在当前 tmux 窗口底部切出方案 A 横条（约 32% 高度）常驻实时架构图：
  tmux split-window -f -v -l 32% -c "$PWD" "glasspipe tui"
  ```
  采用 100% 宽度 2D 框线画布（系统架构分层卡片 + 正交箭头 + 活跃连线高亮；用户全流程左到右树状主干；工作白盒横向阶段条 + 可点击模块胶囊）。支持 SGR 鼠标点击选中、双击下钻、滚轮平移（含横向/Shift 滚轮）、点浮层外关闭（按住 Shift / Option 拖动仍可选字），以及空间 `←↑↓→` 卡片导航、居中浮层（`d` 详情 / `v` 源码 / `g` diff / `r` 提要求 / `/` 搜索）、`a`/`x` 审批与 `R` 重扫；退出（`q` / `Ctrl-C`）自动恢复终端与鼠标模式且不停止共享服务。
- **VS Code / Cursor 扩展（`.vsix` · 侧边栏全闭环）**：`extensions/vscode/`（支持 VS Code `^1.85.0` 与 Cursor；工作区自动跟随、多根选择、不可信与远程/虚拟工作区拦截、侧边栏内一站完成看图、点击源码跳行、提要求/干涉模块、审 `git diff` 确认通过或退回、重新扫描与删除非会话记录）。
  ```bash
  npm run package:vscode
  code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
  ```
- **Codex / Claude Code / Antigravity 开放插件包**（统一基于 `skills/glasspipe/SKILL.md` 与 `glasspipe mcp` stdio，不自动下载二进制、不写业务仓）：
  - **Codex**（`.agents/plugins/marketplace.json` + `plugins/codex/glasspipe/`）：
    ```bash
    codex plugin marketplace add /path/to/glasspipe   # 或 DilzatAzat/glasspipe
    codex plugin add glasspipe@glasspipe-tools
    ```
  - **Claude Code**（`.claude-plugin/marketplace.json` + `plugins/claude/glasspipe/`）：
    ```bash
    claude plugin marketplace add ./                  # 或 DilzatAzat/glasspipe
    claude plugin install glasspipe@glasspipe-tools
    ```
  - **Antigravity**：`plugins/antigravity/glasspipe/`（可用 `agy plugin validate --strict ./plugins/antigravity/glasspipe` 校验或直接安装）。

> 每个客户端只需选用 `glasspipe setup` 或插件包之一，避免重复注册同一个 `glasspipe` MCP 服务。

## 本地开发

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
./start.sh /path/to/your/project    # 本地开发入口
npm run build:release               # 构建单端口发行版
npm run pack:cli                    # 生成可安装的 CLI 包
npm run test:tui-canvas && npm run test:tui     # 运行终端 2D 画布与 TUI 全套测试（含 PTY）
npm run check:plugins && npm run test:plugins   # 校验三端插件包
npm run package:vscode && npm run test:vscode   # 打包并测试 IDE .vsix 扩展
```

`VITE_API_URL` 和 `VITE_WS_URL` 仅供 Vite 开发时覆盖同源代理。开发时若另起 Vite，代理目标为本机服务；将实际开发页面的完整来源加入 `GLASSPIPE_DEV_ORIGINS`，不要使用通配符。`cli/` 负责命令行、客户端配置和 stdio 转发，`server/` 提供本机服务，`web/` 是网页，`plugins/` 是开放插件包，`extensions/vscode/` 是 IDE 通用扩展。
