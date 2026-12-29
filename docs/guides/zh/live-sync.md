# 实时同步：代码和看板始终一致

[English](../live-sync.md)

装好之后，Glasspipe 会在两个方向上自动保持看板和代码一致，不用手动触发：

- **代码变了 → 看板自动更新。** AI 客户端结束一轮回复时，如果有卡片已经和源码对不上，Glasspipe 的 `Stop` 钩子会让同一个 AI 先调用 `check_drift`、把受影响的卡片改对，再把控制权交还给你。
- **对着看板提要求 → 自动送到 AI。** 你在卡片上提的修改要求（`REQ-01`）会由提示词钩子附加到你发出的下一条消息里，AI 直接领取处理，不需要你复制粘贴。

整个过程通过你已经在用的 AI 客户端和 MCP 完成，不额外配大模型 API Key，也不往你的仓库写任何文件。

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

`setup` 默认为每个检测到的客户端装齐三样：`glasspipe` MCP 服务、Glasspipe Skill 和实时同步钩子。它只改用户级配置文件，保留文件里已有的全部钩子，并打印一份回执供 `--undo` 撤销。

| 客户端 | 钩子文件 | 事件 |
|---|---|---|
| **Claude Code** | `~/.claude/settings.json` | `Stop` + `UserPromptSubmit` |
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/hooks.json` | `Stop` + `UserPromptSubmit` |
| **Antigravity** | `~/.gemini/config/hooks.json`（`"glasspipe"` 条目） | `Stop` + `PreInvocation` |
| **Cursor** | — | 仅 MCP + Skill |

重启客户端，让它加载新的 MCP 服务和钩子。

### 第 3 步：运行 `glasspipe doctor`，然后打开看板

```bash
cd /path/to/your/project
glasspipe doctor    # 后台服务、各客户端 mcp / skill / hooks、当前项目的看板
glasspipe tui       # 也可以用 IDE 侧边栏，或在对话里说「展示 Glasspipe 地图」
```

`doctor` 每项检查输出一行，缺什么会给出下一步。每个客户端都显示 `mcp ok · skill ok · hooks ok` 时，实时同步就已经生效。如果项目还没有看板，对 AI 说：「用 Glasspipe 画出这个项目的系统架构和核心用户流程」。

---

## 2. 代码变了 → 看板自动更新

1. 像平常一样让 AI 改代码。
2. 这一轮结束时，`Stop` 钩子会向 Glasspipe 查询哪些卡片和源码对不上：
   - **源码缺失**：卡片指向的文件或符号已经不存在。
   - **源码已变**：关联代码有未提交的改动，或在卡片记录的提交之后被改过。
3. 只要有卡片对不上，钩子就让这一轮继续，并附上一段简短说明：项目、数量、前 5 张卡片及原因。AI 调用 `check_drift`，再用 `upsert_nodes`、`remove_node_ids` 或 `delete_board`（功能下线时）更新看板，然后结束。
4. 钩子会记住已经提示过的状态。代码没有再变时，后面的回合不再打扰，单纯问答不会被打断。

各个入口都会实时显示漂移：卡片上（TUI 为 `!缺失` / `△变动`，网页为 `源码缺失` / `源码已变` 标签）、顶部的汇总（`⚠ 2 源码缺失 · 3 源码已变`），以及详情面板里的具体原因。在 IDE 侧边栏或浏览器里点汇总条可跳到第一张对不上的卡片，也可以一键复制同步指令：

> 用 Glasspipe check_drift 并把看板同步到最新源码

规划中的卡片和没有关联代码的卡片不算漂移；只读示例项目也不会显示。

## 3. 对着看板提要求 → AI 自动更正

1. 选中一张卡片或其中一条报错，点 **提要求**（TUI 里按 `r`），写清要怎么改。
2. 给 AI 发下一条消息，内容随意。提示词钩子会附上最多 5 条待处理要求（`REQ-01 · 模块「登录」（只改这条 E400 提示）：…`），并让 AI 用 `claim_request` 领取。
3. AI 只改这个范围，更新卡片，再用 `complete_request` 回报。卡片变为 **待确认**。
4. 在卡片上查看 `git diff`，然后 **确认通过**（`a`）或 **还要再改**（`x`）。

同一批待处理要求在一个会话里只附加一次。队列有变化，或你的消息里提到 Glasspipe、看板、画板或 `REQ-xx` 编号时，会再次附加。

---

## 4. 排障

| 现象 | 检查 | 处理 |
|---|---|---|
| 卡片显示漂移，但 AI 从不同步 | `glasspipe doctor` 中该客户端的 `hooks` | 运行 `glasspipe setup`，再重启客户端 |
| `hooks conflict` | 已有一个命令不同的 Glasspipe 钩子 | 手动删掉旧条目，或用旧回执 `--undo`，再重新 `setup` |
| 只想要 MCP 和 Skill，不装钩子 | — | `glasspipe setup --no-hooks` |
| 想撤销 setup 加的全部内容 | `setup` 打印的回执路径 | `glasspipe setup --undo /path/to/receipt.json` |
| 不确定哪里过期了 | `glasspipe drift`（退出码 `0` 一致，`1` 有漂移，`3` 未建图或服务未启动） | 让 AI 同步；脚本里用 `glasspipe drift --json` |
| 要求没被领取 | `glasspipe doctor` 中的 `open_requests` | 确认要求仍是待领取状态；在消息里提到 `REQ-xx` 即可再次附加 |

钩子永远不会卡住客户端：服务未启动、目录没有建图或出现任何异常时，它会立即返回且不输出内容。`--undo` 只删除 Glasspipe 自己的条目，同一文件里的其他钩子逐字节保持不变。
