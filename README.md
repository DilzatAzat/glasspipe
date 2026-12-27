# Glasspipe

**一张跟着代码走的项目地图：看懂项目怎么运作，指着图让 AI 改，再看着 diff 验收。**

打开项目，先看到「用户全流程」：人从第一个动作开始，会经过哪些页面、得到哪些结果；一键切到「系统架构」，看前后端、存储和云端怎么连起来。点进一步，看到「点了之后会发生什么」：成功走哪条路，每一种报错在哪一行；AI 写了幕后步骤的地方，还能看到它幕后经过了哪几步。在图上点中一处，写一句要求交给 AI；AI 改完会回报，图上对应的地方会亮起来，点开就是 diff。

图上每一张卡都连着真实的代码行。代码变了，Glasspipe 自己知道哪块图过期了，AI 下次改代码时会顺手修好。

---

## 30 秒启动

需要 Node.js 20.19+（或 22.12+）和 git。

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
./start.sh /path/to/your/project
```

浏览器打开 <http://localhost:5173>。第一次运行会自动安装依赖。

- 地图存在 `~/.glasspipe/projects/<项目>/`，**不会往你的项目里写任何文件**。
- 左上角可以切换项目，或者输入另一个本地目录接入；「Glasspipe 示例（只读）」可以随便点。
- 服务默认只监听本机（`127.0.0.1:3100`），没有登录，不要暴露到公网。

## 接上你的 AI（一行命令）

Glasspipe 启动后，在你的 AI 工具里加上它的 MCP 地址：

| 工具 | 命令 |
|---|---|
| Claude Code | `claude mcp add --transport http glasspipe http://localhost:3100/mcp` |
| Codex | `codex mcp add glasspipe --url http://localhost:3100/mcp` |
| Cursor | 在 `.cursor/mcp.json` 写入 `{ "mcpServers": { "glasspipe": { "url": "http://localhost:3100/mcp" } } }` |
| 其他支持 MCP 的工具 | Streamable HTTP 地址：`http://localhost:3100/mcp` |

连上之后，网页上会显示「已连接 Claude Code」之类的状态。

再装上 Skill，让 AI 知道怎么画一张好图、改完代码要顺手更新地图：

```bash
# Claude Code
mkdir -p ~/.claude/skills && cp -R skills/glasspipe ~/.claude/skills/
# Codex
mkdir -p ~/.agents/skills && cp -R skills/glasspipe ~/.agents/skills/
```

Cursor 等其他工具：把 [`skills/glasspipe/SKILL.md`](skills/glasspipe/SKILL.md) 的内容加进项目规则。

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

### ④ 看 AI 和自动化脚本这次到底做了什么（运行白盒）

切到顶部的「运行白盒」：左边是一次次运行，右边是这次运行的每一步。调用了哪个工具（MCP、接口、命令行、浏览器、大模型、文件、飞书、数据库）、输入输出是什么、为什么走这一步、成功还是重试、花了多久多少钱。点「在图上定位」会回到流程图，把这次运行经过的步骤按顺序点亮。

- **本机的 Claude Code / Codex**：不用做任何配置。Glasspipe 读本机会话记录，自动把它在这个项目里的工具调用排成一条运行记录（只读）。
- **你自己的测试脚本、E2E、流水线**：接了 MCP 的 AI 用 `start_run` → `record_span` → `finish_run` 上报；其他脚本用 HTTP：

```bash
RUN=$(curl -s -X POST localhost:3100/api/runs -H 'Content-Type: application/json' \
  -d '{"harness":"AuditBot E2E","title":"导入回归"}' | jq -r .run.id)
curl -s -X POST localhost:3100/api/runs/$RUN/spans -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /v3/task","title":"提交导入任务","files":["src/routes/github.ts"]}'
curl -s -X POST localhost:3100/api/runs/$RUN/finish -H 'Content-Type: application/json' -d '{"status":"ok"}'
```

带上 `files`，这一步会自动关联到代码覆盖这些文件的那张卡片。文字里的密钥、Token 会在保存前打码；每个项目最多保留 30 条运行记录，存在 `~/.glasspipe/projects/<项目>/runs.json`，不写进你的仓库。

---

## 给 AI 用的 MCP 接口

| 类型 | 名称 | 用途 |
|---|---|---|
| Prompt | `map_project` | 为已有代码画架构图和核心流程 |
| Prompt | `design_blueprint` | 动工前画规划中的蓝图 |
| Prompt | `glasspipe_next` | 领取并处理地图上标记的修改 |
| Tool | `get_cold_start_context` | 项目入口、报错原文、包结构，免全仓搜索 |
| Tool | `sync_pipeline` / `upsert_nodes` | 整张写入 / 按 id 增量修改画布 |
| Tool | `check_drift` | 哪些卡片和代码对不上了 |
| Tool | `get_pipeline_context` | 读某张图或某个节点的完整上下文 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 地图上标记的修改：查看、领取（同一条只会被一个 AI 领走）、回报 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 运行白盒：上报一次运行的每一步（工具、输入输出、决策原因、耗时、成本），或者读回来 |

浏览器和其他工具用的 REST 接口：`GET /api/boards`、`/api/search`、`/api/file`、`/api/diff`、`/api/requests`、`/api/runs`。完整定义见 [`docs/CONTRACT.md`](docs/CONTRACT.md)。

## 常用设置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3100` | 服务端口（MCP、REST、WebSocket） |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 地图和修改请求存放的位置 |
| `PIPELINE_EXTRA_PROJECTS` | 空 | 启动时一起登记的其他项目目录，用 `:` 分隔 |
| `PIPELINE_WATCH` | `1` | 设为 `0` 关闭本地改动和 AI 活动监测 |
| `HOST` | `127.0.0.1` | 监听地址；改成 `0.0.0.0` 会暴露到网络，请自行加防护 |

如果项目里已经有 `.pipeline/boards.json`，Glasspipe 会直接使用它，方便团队把地图提交进仓库共享。

## 开发

```bash
npm run install:all   # 安装 server/ 和 web/ 的依赖
npm run dev           # 等同于 ./start.sh
npm run build         # 构建 server 和 web
```

目录：`server/`（MCP + REST + WebSocket 服务）、`web/`（网页）、`skills/glasspipe/`（AI Skill）、`docs/CONTRACT.md`（前后端与 AI 共用的接口契约）。
