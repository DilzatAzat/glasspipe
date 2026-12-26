# TASK_BOARD — Glasspipe

- **最后更新时间**：2026-12-26 21:28
- **核心定位**：面向开发者与团队内部工程师的**「可视化项目框架图 & AI 协同蓝图工作台」**——既能把已有代码还原成一眼看懂的全宽架构图与渐进展开业务树（快速理解项目 + 验收 AI 改动），也能在新项目动工前和 AI 一起梳理框架蓝图、指着模块派活落地。
- **当前阶段**：V1.0 全宽正交路线图、渐进分支树、蓝图规划态与免搬运 AI 协同闭环开发中
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- **Leader**：写入 V1.0 契约 [docs/CONTRACT.md](docs/CONTRACT.md)，创建隔离 worktree 并行派发：
  - **T-1226-12（Claude Code / `v10-server`）**：新增 `planned`（规划中/待实现）蓝图节点状态；新增跨客户端 AI 待办指令队列 `requests.ts`（REST + MCP `list_requests / claim_request / complete_request` + `glasspipe_next` Prompt）；新增安全 `GET /api/diff` 改动对比接口；内置 `map_project`（已有项目自动出图）与 `design_blueprint`（新项目框架梳理）MCP Prompts 及 `get_cold_start_context` 工具；编写团队开箱即用的 `skills/glasspipe/SKILL.md` 与中文 `README.md`
  - **T-1226-13（Codex / `v10-web`）**：按已确认的两张概念图重构前端——全宽空间正交系统地图（`《X 是怎么工作的？》`）+ 底部「试走真实路线 / AI 刚刚改了哪」引导条；`+N / −` 渐进式共享圆角树干分支图（`《X 后，会发生什么？》`，虚线挂旁路，彻底消灭“分支续接”和全屏灰白堆叠表单）；按需滑出右侧简洁抽屉（黑话清零、一行折叠源码与内联 `git diff`、精确单报错范围、`标记给 AI` 队列 + `复制要求` 双通道）；面向团队工程师的「已有项目出图 vs 新项目梳框架」零门槛空状态引导

## 下一步待办（按优先级）
1. **双端交叉审查（T-1226-14 / T-1226-15）**：核对 V1.0 前后端接口、蓝图态与已有项目态切换、视觉还原度与交互防错
2. **合入验收与视觉对比**：在真实 Chrome 对 `skill-platform`、`tripo-developer-platform-audit` 及全新未建图项目截图对比概念稿，零报错后推送 `origin/main`
3. **V1.1 后续规划**：`npx glasspipe` 单包 CLI 发布与团队一键共享只读静态架构 HTML 导出

## 已完成里程碑摘要
- [x] **开源标杆深度调研与视觉概念原型确认（`T-1226-08` ~ `T-1226-11`）**：确立全宽正交地图 + 渐进分支树 + 团队理解/规划双场景定位
- [x] **V0.6 多项目隔离与行级 `CodeAnchor` 地基**（`1fa708c`）：`~/.glasspipe` 无侵入分仓、行窗口读取、批量 Git 漂移检测、125 项服务端回归测试
- [x] **V0.1 ~ V0.5 早期演进**（`6655cba` → `6fa9668`）

## 阻塞项
- 无

## 有效约束
- **零工程黑话**：界面严禁出现“锚点 / 待核对 / 定位失效 / 扫描发现 / 分支续接 / 存为备忘”等内部术语；未写代码的蓝图节点显示「规划中」而非报错
- **无侵入与跨客户端通用**：外部仓库零 `.pipeline/` 污染；同时支持 Ghostty+tmux CLI（Claude Code / Codex / Antigravity）与桌面客户端（Cursor / Claude Desktop）
