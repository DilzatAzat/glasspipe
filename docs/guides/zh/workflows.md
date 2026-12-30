# 四种日常工作流实操教程

[English](../workflows.md) &nbsp;|&nbsp; **简体中文** &nbsp;|&nbsp; [← 返回主页](../../../README_zh.md)

终端 2D TUI、VS Code / Cursor 侧边栏、MCP Apps 对话窗和浏览器共用同一份实时状态。下面按最常用的四个开发场景一步步说明怎么配合 AI 使用。

装上 `glasspipe setup` 的实时同步钩子后（Codex CLI、Claude Code 和 Antigravity），其中两个场景更省事：出现新的漂移时，AI 这一轮结束前会核对源码并更新看板；你在卡片上提的要求会作为参考附加到 AI 的下一条提示里，AI 仍按你这条提示的意思做事。详见 **[实时同步教程](live-sync.md)**。

---

## 场景 1：接手陌生项目，3 分钟看清流程和报错

### 第一步：让 AI 画图
在任意接入了 Glasspipe 的 AI 客户端里发送：

> 「用 Glasspipe 画出这个项目的整体框架和核心流程」

*（也可以直接调用 MCP prompt `map_project`。）*

AI 会自动完成三件事：
1. 调用 `get_cold_start_context({ project_dir })`，一次拿到包结构、路由/命令入口和报错原文，免去全仓 grep；
2. 画出两张根图：
   - **用户全流程**（`journey`）：从用户第一个动作一路展开到所有成功结果与报错提示，并记录关键节点的幕后步骤（`trace`）；
   - **系统架构**（`live`）：按层从左到右排列 6–10 个核心模块，连线标注调用关系；
3. 调用 `check_drift({ project_id })` 自检每张卡片的代码位置是否准确。

### 第二步：看图与按报错原文定位
- 点击或按 `Enter` 进入带 `+N` 的卡片，逐层展开内部流程。
- 排查线上或测试报错时，按 `/`（TUI）或 `⌘K`（IDE / MCP Apps / 浏览器），直接粘贴用户看到的报错原文，就能一步跳到对应的分支卡片和源码行。

<p align="center">
  <img src="../../assets/preview-journey.png" alt="用户全流程分支树与具体报错卡片" width="100%" />
</p>

---

## 场景 2：写代码前先画蓝图，定好结构再开工

做新功能或新服务之前，先用图把边界和异常分支对齐，能省掉大量返工。

### 第一步：让 AI 先画虚线规划卡
> 「先用 Glasspipe 梳理一下要做的 [功能 X] 模块和报错分支，先画图暂不写代码」

*（对应 MCP prompt `design_blueprint`。）*

AI 会先问 3–5 个关键问题（从哪里触发、成功什么样、哪些报错要单独处理、哪些操作会回到首页或原地生效），然后用虚线「规划中」卡片画出完整蓝图，不改业务代码。

### 第二步：审完蓝图再逐步落地
- 对着图一起删改调整，满意后再让 AI 开始写代码；
- 每写完一个模块或分支，AI 通过 `upsert_nodes` 挂上真实文件和符号，对应卡片会自动从虚线「规划中」转成正式卡片。

---

## 场景 3：指着图让 AI 改代码，看着 `git diff` 验收

不用写长段文字向 AI 解释「哪个文件第几行哪种情况下」，直接在图上点中它。

### 第一步：在图上标出修改要求
1. 在 **TUI（按 `r`）**、**IDE 侧边栏**、**MCP Apps** 或**浏览器**中选中目标节点，或者选中某一条具体报错。
2. 写清楚要求（例如：「先提示检查仓库地址和分支，不要改权限校验逻辑」）。
3. 提交到修改队列（生成 `REQ-01`）；在 MCP Apps 对话窗里也可以顺手点「发回对话」。

### 第二步：交给任意连着 Glasspipe 的 AI
在 Claude Code、Codex、Cursor 或 Antigravity 里说：

> 「处理我在地图标的那处」

*（或者执行斜杠命令 `/glasspipe:glasspipe_next`。）*

AI 会原子领取 `REQ-01`（多端并行也不会重复领同一条），严格按限定范围改完代码、同步更新地图并调用 `complete_request` 回报。

装了实时同步钩子时，提示词钩子会把前 5 条待处理要求（`REQ-01 · 模块「…」：…`）作为参考附加到你的下一条消息里，所以直接说「处理 REQ-01」就行。只有你明确要求时 AI 才会领取；关于看板的提问只会得到回答，不领取要求、不改代码。在消息里提到 Glasspipe、看板或 `REQ-xx` 会在同一会话里再次附加这 5 条，但不会把其他编号加进来。待处理要求超过 5 条时，AI 会用 `list_requests` 找到你要的那条。

### 第三步：看 `git diff` 拍板
图上对应卡片会亮起待确认标记。打开统一 `git diff`（TUI 里按 `g`，或在抽屉里点看 diff）：
- 改得对 → 点「确认通过」（TUI 按 `a`）→ `REQ-01` 完结；
- 还要调 → 点「还要再改」（TUI 按 `x`）→ 退回队列继续修。

---

## 场景 4：盯着 AI 与自定义测试脚本的运行进度（工作白盒）

<p align="center">
  <img src="../../assets/preview-work.png" alt="工作白盒宏观阶段与涉及模块" width="100%" />
</p>

### 本机 Claude Code / Codex：免配置自动采集
只要你在已建图的仓库里跑 Claude Code 或 Codex CLI，Glasspipe 会以只读方式读取本机会话日志，自动把零散的命令和工具调用归类成「调研 → 改造 → 验证」阶段和受影响的业务模块。底层明细默认收起，想排查具体命令时再按 `e`（TUI）或点击展开。

点击任意受影响模块，可以直接跳到对应地图卡片，或者发起模块级干涉。

### 接入自己的 E2E / CI / 评测脚本
可以用 MCP 工具（`start_run` → `record_span` → `finish_run`），也可以在任何脚本里直接发本机 HTTP 请求：

```bash
set -euo pipefail
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

# 1. 开始一次运行记录
RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"导入链路回归"}' \
  | jq -er '.run.id | @uri')

# 2. 上报步骤（带上 files 会自动关联到覆盖该文件的地图卡片）
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"验证 404 拦截","status":"ok","files":["src/routes/import.ts"],"duration_ms":142}'

# 3. 结束运行
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{"status":"ok","summary":"404 与权限校验全部通过"}'
```

所有文本里的密钥和 Token 在落盘前会自动打码；每个项目在 `~/.glasspipe/projects/<id>/runs.json` 中最多保留 30 条运行记录。
