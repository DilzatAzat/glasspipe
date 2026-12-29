# 接入 AI 客户端教程（`glasspipe setup` 与插件包）

[English](../ai-clients.md) &nbsp;|&nbsp; **简体中文** &nbsp;|&nbsp; [← 返回主页](../../../README_zh.md)

Glasspipe 支持 **Codex CLI**、**Claude Code**、**Cursor**、**Antigravity**、**Claude Desktop** 以及其他标准 MCP 客户端。同一个客户端在「`glasspipe setup`」和「插件包」里**任选一种**即可，避免重复注册 `glasspipe` MCP 服务。

---

## 1. 方式一：一键安全配置（`glasspipe setup`）

建议先退出要配置的 AI 客户端，再用 `--dry-run` 预览变更：

```bash
glasspipe setup --dry-run                       # 先看探测到的客户端和准备修改的文件
glasspipe setup                                 # MCP + Skill + 实时同步钩子
glasspipe setup --no-hooks                      # 只装 MCP 与 Skill
glasspipe setup --client codex,claude,cursor,agy
```

安全机制：
- 只改**用户级配置文件**，绝不向任何业务仓库写文件；
- 保留 JSONC / TOML 原有注释与格式；
- 已有完全相同的配置时自动跳过（重复执行无副作用）；
- 检测到用户自定义的同名冲突配置时直接报冲突并停止，绝不强行覆盖（即使加了 `--yes`）；
- 写入后会在 `~/.glasspipe/setup/<tx>/receipt.json` 记录回执，想撤销时执行：
  ```bash
  glasspipe setup --undo /absolute/path/to/receipt.json
  ```

`setup` 默认同时安装实时同步钩子，之后看板和代码自动保持一致，不用额外操作：`Stop` 钩子在一轮回复结束前让 AI 更新对不上的卡片，提示词钩子把看板上待处理的要求（`REQ-xx`）附加到你的下一条消息。完整说明见 **[实时同步教程](live-sync.md)**。`--undo` 也会移除 Glasspipe 的钩子条目，同一文件里的其他钩子保持不变。

### `glasspipe setup` 对应的用户级配置路径

| 客户端 | 用户级 MCP 配置 | Skill 文件路径 | 实时同步钩子 |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/SKILL.md` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/SKILL.md` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/SKILL.md` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/SKILL.md` | `~/.gemini/config/hooks.json` |

---

## 2. 方式二：开放插件包

仓库内置了基于 `skills/glasspipe/SKILL.md` 构建好的三端插件包与市场索引。插件只通过 stdio 调用本机的 `glasspipe mcp`，不自动下载二进制、不装生命周期钩子、不向业务仓写文件。

### Codex CLI
```bash
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools
```
*（也可以指向本地克隆路径：`codex plugin marketplace add /path/to/glasspipe`。）*

### Claude Code
```bash
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

### Antigravity
直接从 `plugins/antigravity/glasspipe/` 安装；可用下面命令校验插件包完整性：
```bash
agy plugin validate --strict ./plugins/antigravity/glasspipe
```

---

## 3. 手动配置（Claude Desktop 及其他 MCP 客户端）

在支持 JSON 格式 MCP 配置的客户端（如 Claude Desktop）里加入：

```json
{
  "mcpServers": {
    "glasspipe": {
      "command": "glasspipe",
      "args": ["mcp"]
    }
  }
}
```

- 如果客户端找不到 `PATH` 里的 `glasspipe`，把 `"glasspipe"` 换成终端执行 `which glasspipe` 得到的绝对路径。
- 需要连接自定义端口的后台服务时，把参数改为 `["mcp", "--port", "3200"]`，或在环境变量里加 `"GLASSPIPE_PORT": "3200"`。
- 支持 Streamable HTTP 的客户端也可以直接连运行中的 `http://127.0.0.1:3100/mcp`（需要固定单个项目时用 `http://127.0.0.1:3100/mcp?project_id=<编码后编号>`）。

---

## 4. 验证是否接入成功

1. 重启对应 AI 客户端。
2. 检查工具列表里是否出现 `resolve_project`、`get_cold_start_context` 和 `show_glasspipe`。
3. 对 AI 说一句：「用 Glasspipe 解析当前工作区目录」。正常情况下会返回当前项目的 `project_id` 和项目地址。
4. 在项目目录运行 `glasspipe doctor`。每个客户端应显示 `mcp ok · skill ok · hooks ok`（Cursor 没有钩子，显示 `hooks n/a`）。`glasspipe drift` 列出和源码对不上的卡片。
