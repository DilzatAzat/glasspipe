# AI 对话窗内嵌教程（MCP Apps · `ui://`）

[English](../mcp-apps.md) &nbsp;|&nbsp; **简体中文** &nbsp;|&nbsp; [← 返回主页](../../../README_zh.md)

Glasspipe 实现了官方 **MCP Apps 扩展协议**（`io.modelcontextprotocol/ui`，版本 `2026-01-26`）。在支持 MCP Apps 的图形化 AI 客户端（例如 Claude Desktop、Cursor、VS Code Chat）里，Glasspipe 的交互视图可以直接嵌在聊天消息中渲染。

<p align="center">
  <img src="../../assets/preview-claude-chat.png" alt="Glasspipe 通过 MCP Apps 直接内嵌在 Claude / AI 对话窗中" width="100%" />
</p>

---

## 1. 准备工作

1. 安装本机全局 `glasspipe` CLI（`npm run build:release` 会自动把前端内联打成单文件 `dist/mcp-app/viewer.html`）。
2. 在你的 AI 客户端接入 `glasspipe mcp`（stdio 模式，详见[接入 AI 客户端教程](ai-clients.md)）。
   - `glasspipe mcp` 会自动向本机后台服务透传 `tools/*`、`prompts/*`、`resources/list`、`resources/read` 以及客户端的 `extensions` 能力声明。

---

## 2. 在对话窗里唤出地图

直接用自然语言告诉 AI：

- 「用 Glasspipe 展示当前项目的地图」
- 「用 Glasspipe 打开这个项目的系统架构图」
- 「在 Glasspipe 里看看最近的运行状态」

AI 底层会调用 `show_glasspipe`：

```json
{
  "name": "show_glasspipe",
  "arguments": {
    "project_dir": "/absolute/path/to/your/repo",
    "view": "journey"
  }
}
```

支持的可选参数：
- `project_dir` 或 `project_id`：指定目标仓库（严格按项目隔离，不会跨项目猜测）。
- `view`：`"journey"`（用户全流程）、`"architecture"`（系统架构）或 `"runs"`（工作白盒）。
- `board_id` / `node_id`：打开时直接跳转到指定子图或展开指定节点的详情抽屉。

---

## 3. 对话窗内的交互能力

- **首屏零等待、不浪费上下文 Token**：`show_glasspipe` 把精简文字摘要返回给模型，而把首屏完整快照放在模型不可见的 `_meta.glasspipe` 字段里，iframe 加载完直接渲染（即便宿主剥离了 `_meta`，前端也会自动回退调一次 `glasspipe_app_read` 拉取）。
- **直接读写操作**：点选节点、看源码与 `git diff`、全局搜索、提修改要求、点确认通过/退回、重新扫描——全部走仅对 App 可见的 MCP 工具 `glasspipe_app_read` 和 `glasspipe_app_mutate`（标记为 `visibility: ["app"]`，不会污染模型工具列表）。
- **一键「发回对话」（`ui/message`）**：在节点详情抽屉里点「发回对话」，可以把当前节点、具体报错或待办要求直接发送到当前聊天输入框，让 AI 紧接着动手改。
- **自动跟随明暗主题与高度**：读取宿主的 `hostContext.theme` 与白名单样式变量自动切换浅色/深色主题，并通过 `ResizeObserver` 防抖上报高度（钳制在 `360px–900px`）。
- **可选在浏览器打开（`ui/open-link`）**：只对校验通过的本机回环地址 `http://127.0.0.1:<port>/?project=<id>` 生效。

---

## 4. 纯文本客户端降级与安全边界

- **纯终端客户端（Claude Code / Codex CLI）**：同样可以安全调用 `show_glasspipe`，会返回可读的精简文本摘要（项目名、地图数、待审数、运行数和本机链接），不会报错。
- **严格零外链沙箱**：`ui://glasspipe/viewer` 以 `text/html;profile=mcp-app` 返回，CSP 声明 `connectDomains: []`、`resourceDomains: []`；全部 CSS、JS、SVG 图标均已内联，沙箱内不调用 `fetch`、`WebSocket` 或 `history.pushState`。
- **与 HTTP 一致的读写沙箱**：`glasspipe_app_read` 拦截 `..`、逃逸软链、`.env*`、`.pem`、`.key`（返回 `403 ACCESS_DENIED`）；`glasspipe_app_mutate` 限制请求体 `<= 64 KB`、守卫内置 `demo` 只读、校验 `expected_revision`（`409`），写失败绝不自动重试。
