# 实时同步：代码和看板始终一致

[English](../live-sync.md)

装好之后，Glasspipe 通过 AI 客户端里的钩子，在两个方向上把看板和代码连起来：

- **代码变了 → 看板自动更新。** AI 客户端结束一轮回复时，如果 Glasspipe 发现了新的漂移，`Stop` 钩子会让同一个 AI 先调用 `check_drift`、把受影响的卡片改对，再把控制权交还给你。AI 只核对源码、更新看板，不会因为这条提示去改业务代码。
- **对着看板提要求 → AI 能看到。** 你在卡片上提的修改要求（`REQ-01`）会由提示词钩子作为参考信息附加到你的下一条消息里。AI 仍然按你这条消息的意思做事，只有你明确要求时才会领取。

支持钩子的客户端是 **Codex CLI、Claude Code 和 Antigravity**。Cursor 只装 MCP 和 Skill（显示 `Hooks n/a`）。整个过程通过你已经在用的 AI 客户端和 MCP 完成，不额外配大模型 API Key，也不往你的仓库写任何文件。

---

## 1. 三步开箱

### 第 1 步：安装 CLI

需要 Node.js `20.19+`（或 `22.12+`）和 Git。

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

### 第 2 步：运行 `glasspipe setup`，然后重启 AI 客户端

```bash
glasspipe setup --dry-run   # 可选：先列出会改动的每个文件
glasspipe setup             # MCP 服务 + Skill + 实时同步钩子
```

`setup` 默认为每个检测到的客户端安装 `glasspipe` MCP 服务和 Glasspipe Skill，并为支持钩子的三个客户端安装实时同步钩子。它只改用户级配置文件，保留文件里已有的全部钩子，并打印一份回执供 `--undo` 撤销。没有终端时（例如在脚本里）只预览不写入，加 `--yes` 才会执行。

| 客户端 | 钩子文件 | 事件 |
|---|---|---|
| **Claude Code** | `~/.claude/settings.json` | `Stop` + `UserPromptSubmit` |
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/hooks.json` | `Stop` + `UserPromptSubmit` |
| **Antigravity** | `~/.gemini/config/hooks.json`（`"glasspipe"` 条目） | `Stop` + `PreInvocation` |
| **Cursor** | — | 仅 MCP + Skill（`Hooks n/a`） |

重启客户端，让它加载新的 MCP 服务和钩子。**Codex：** 首次启动时会提示审查新钩子，请批准 glasspipe 的 `Stop` 和 `UserPromptSubmit` 钩子；批准之前它们不会运行。

Glasspipe 插件和手动配置的 `glasspipe mcp`（stdio）都不会安装钩子，需要实时同步请运行 `glasspipe setup`。

下面两种任选一种，不要先后连着运行：

| 想要 | 命令 |
|---|---|
| MCP + Skill + 钩子（默认） | `glasspipe setup` |
| 只要 MCP + Skill | `glasspipe setup --no-hooks` |

`--no-hooks` 只是不安装钩子，不会删除已经装好的钩子。要删除，请用当初安装钩子那次 setup 的回执撤销（见「排障」）。

#### 从旧版 Glasspipe 升级

旧版安装的 Skill 文件可能和新版不同。这时 `setup` 会报 `Skill conflict`，并且不为这个客户端写入任何内容（包括钩子），以免覆盖你的改动：

1. 先运行 `glasspipe setup --dry-run`，看清哪些文件冲突。
2. 如果从没改过已安装的文件，用旧回执撤销旧版（`glasspipe setup --undo /absolute/path/to/receipt.json`），再重新运行 `glasspipe setup`。
3. 如果改过，先备份，和新版逐项比对，再手动合并。

### 第 3 步：运行 `glasspipe doctor`，然后打开看板

```bash
cd /path/to/your/project
glasspipe doctor    # 后台服务、各客户端 mcp / skill / hooks、当前项目的看板
glasspipe tui       # 也可以用 IDE 侧边栏，或在对话里说「展示 Glasspipe 地图」
```

`doctor` 第一行是服务状态，接着每个客户端一行（`MCP ok · Skill ok · Hooks ok`），然后是当前项目一行，缺什么都会给出下一步。`Hooks ok` 只说明钩子配置已就位，实时同步还要同时满足下面三点，请一并核对：

1. **服务在运行**：第一行显示 `running` 而不是 `stopped`。在项目里运行 `glasspipe tui` 或 `glasspipe` 会启动服务，`doctor` 本身不会启动。
2. **项目已建图**：项目一行有项目 ID，画板数至少为 1。没有的话，对 AI 说：「用 Glasspipe 画出这个项目的系统架构和核心用户流程」。
3. **客户端已连接**：AI 客户端打开时，`MCP 会话` 大于 `0`。

满足之后再运行一次 `glasspipe doctor`。项目一行的 `待办 N` 是待领取要求的数量；在 `glasspipe doctor --json` 里对应 `project.open_requests`，同样只是数量，不是清单。要看具体有哪些要求，让 AI 调用 `list_requests`。

---

## 2. 代码变了 → 看板自动更新

1. 像平常一样让 AI 改代码。
2. 这一轮结束时，`Stop` 钩子会向 Glasspipe 查询哪些卡片和源码对不上：
   - **源码缺失**：卡片指向的文件或符号已经不存在。
   - **源码已变**：关联代码有未提交的改动、在卡片记录的提交之后被改过，或者那次提交已无法读取。
3. 钩子第一次见到新的漂移签名时，会让这一轮继续，并附上一段简短说明：项目、数量、前 5 张卡片及原因。签名由 HEAD 提交、未提交改动的路径和漂移卡片共同决定。AI 调用 `check_drift`，用 `upsert_nodes` 更新卡片、用 `upsert_nodes` 的 `remove_node_ids` 参数删除卡片，功能整体下线时用 `delete_board` 删除画板，然后结束。它不会因为这条提示去改业务代码。
4. 同一个签名只提示一次。反复修改同一个文件，签名不变，钩子不再打扰；有了新提交、新的改动路径或漂移卡片变了，签名随之变化，钩子会再提示一次，单纯问答的回合也会。

AI 更新之后，卡片仍可能显示「源码已变」，例如改动还没提交时，这是正常现象。手动核对可运行 `glasspipe drift`，或让 AI 调用 `check_drift`。

各个入口都会实时显示漂移：卡片上（TUI 为 `!缺失` / `△变动`，网页为 `源码缺失` / `源码已变` 标签）、顶部的汇总（`⚠ 2 源码缺失 · 3 源码已变`），以及详情面板里的具体原因。在 IDE 侧边栏或浏览器里点汇总条可跳到第一张对不上的卡片，也可以一键复制同步指令。复制的内容以下面这句开头，并附上当前项目名和 `project_id`，在别的工作区的对话里也能分辨出是哪个项目：

> 用 Glasspipe check_drift 并把看板同步到最新源码

如果对话或剪贴板拒绝了这段文字，汇总条会明确提示失败，并显示完整指令供手动复制。规划中的卡片和没有关联代码的卡片不算漂移；只读示例项目也不会显示。

## 3. 对着看板提要求 → AI 能看到

1. 选中一张卡片或其中一条报错，点 **提要求**（TUI 里按 `r`），写清要怎么改，再点 **标记给 AI** 加入队列。
2. 给 AI 发下一条消息。提示词钩子会附上前 5 条待处理要求（`REQ-01 · 模块「登录」（只改这条 E400 提示）：…`），并注明这些仅作参考，不改变当前任务。
3. AI 照常处理你的消息，只有你明确要求时（例如「处理 REQ-01」）才用 `claim_request` 领取。像「这张看板怎么读？」这样的提问只会得到回答，不领取要求，也不改代码。如果不清楚你指的是哪一条，AI 会先问你。
4. 领取之后，AI 只改这个范围，更新卡片，再用 `complete_request` 回报。卡片变为 **待确认**。
5. 在卡片上查看 `git diff`，然后 **确认通过**（`a`）或 **还要再改**（`x`）。

同一批待处理要求在一个会话里只附加一次。队列有变化，或你的消息里提到 Glasspipe、看板、画板或 `REQ-xx` 编号时，会再次附加。每次只附加前 5 条，提到某个编号也不会把它加进来。待处理要求超过 5 条时，请让 AI 用 `list_requests` 找到你要的那条，再按编号领取。

---

## 4. 排障

| 现象 | 检查 | 处理 |
|---|---|---|
| 卡片显示漂移，但 AI 从不同步 | `glasspipe doctor` 的服务一行和该客户端的 `Hooks` | 启动服务（`glasspipe tui`）；钩子缺失就运行 `glasspipe setup`，再重启客户端。Codex 提示审查时请批准 glasspipe 钩子 |
| `Hooks conflict` | 已有一个命令不同的 Glasspipe 钩子 | 手动删掉旧条目，或用旧回执 `--undo`，再重新 `setup` |
| 升级后出现 `Skill conflict` | `glasspipe setup --dry-run` | 见上文「从旧版 Glasspipe 升级」 |
| 想撤销 setup 加的全部内容 | `setup` 打印的回执路径 | `glasspipe setup --undo /path/to/receipt.json` |
| 不确定哪里过期了 | `glasspipe drift`（退出码 `0` 一致，`1` 有漂移，`3` 未建图或服务未启动） | 让 AI 同步；脚本里用 `glasspipe drift --json` |
| 要求没被领取 | `glasspipe doctor`（`待办 N`） | 确认它仍是待领取状态，然后按编号要求，例如「处理 REQ-07」。超过 5 条时 AI 会用 `list_requests` 查找 |

钩子永远不会卡住客户端：服务未启动、目录没有建图或出现任何异常时，它会输出 `{}` 并以 `0` 退出，这一轮照常进行。服务未启动时，`Stop` 钩子直接放行，提示词钩子仍会读取本地的要求队列。`--undo` 只删除 Glasspipe 自己的条目，同一文件里的其他钩子逐字节保持不变。
