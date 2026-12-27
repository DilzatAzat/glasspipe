# TASK_BOARD — Glasspipe

- **最后更新时间**：2026-12-27 14:03
- **核心定位**：面向开发者与团队内部工程师的**「可视化项目框架图 & AI 协同蓝图工作台」**——既能把已有代码还原成一眼看懂的全宽架构图与渐进展开业务树（快速理解项目 + 验收 AI 改动），也能在新项目动工前和 AI 一起梳理框架蓝图、指着模块派活落地。
- **当前阶段**：V1.0 全宽正交架构地图、`+N` 渐进分支树、新项目蓝图规划态、内联 `git diff` 验收与团队开箱 Skill/README 已上线并同步 GitHub
- **仓库路径**：`/Users/dilzay/projects/glasspipe`
- **GitHub 远端**：`https://github.com/DilzatAzat/glasspipe`（每次里程碑合入 `main` 后自动推送 `origin/main`）
- **接口契约**：[docs/CONTRACT.md](docs/CONTRACT.md)

## 当前正在做
- 无（V1.0 已通过全栈构建、232 项服务端回归测试、真实提交后多文件 diff 联调与跨三仓 Chrome 视觉验收，`http://localhost:5173` 在线运行中）

## 下一步待办（按优先级）
1. **收集团队内部工程师在真实项目上的试用反馈**：观察新同事接手已有仓库与新功能蓝图共创的实际手感，持续微调细节
2. **V1.1 团队便携分发与静态分享**：
   - `npx glasspipe` 单包 CLI（Stdio/HTTP 双模 MCP 桥接 + 一键安装 Skill）
   - 支持导出单文件只读交互式 HTML 架构快照，方便贴入飞书文档或 PR 评审分享给未装本地服务的同事

## 已完成里程碑摘要
- [x] **V1.0 全面体验重构与团队开箱闭环（`T-1226-08` ~ `T-1227-04`）**：
  - **视觉与交互脱胎换骨**：砍掉三栏灰白工单表与全部 7 类工程黑话；落地全宽从左到右正交系统地图（`《X 是怎么工作的？》` + 底部真实路线试走导览）与 `+N / −` 共享圆角树干渐进分支图（`《X 后，会发生什么？》` + 虚线旁路保护 + 来路高亮）；未选中结果前隐藏右抽屉，首屏零滚屏完成报错查看、一行源码展开与修改标记
  - **已有项目理解 + 新项目蓝图共创双场景**：新增 `planned`（规划中虚线蓝图卡）节点状态与双卡片欢迎页；内置 `map_project`、`design_blueprint`、`glasspipe_next` MCP Prompts 以及团队即插即用 [skills/glasspipe/SKILL.md](skills/glasspipe/SKILL.md) 与 [README.md](README.md)
  - **跨客户端 AI 指令队列与 `git diff` 原地验收**：`requests.ts`（`open → claimed → review → done`，带 `project_id` 跨调用防串仓、`base_commit` 提交后基线保留与 `revision` 并发保护）+ 安全沙箱 `GET /api/diff` 红绿对比
- [x] **V0.6 多项目隔离与行级 `CodeAnchor` 地基**（`1fa708c`）
- [x] **V0.1 ~ V0.5 早期演进**（`6655cba` → `6fa9668`）

## 阻塞项
- 无

## 有效约束
- **零工程黑话**：界面严禁出现“锚点 / 待核对 / 定位失效 / 扫描发现 / 分支续接 / 任务包 / 存为备忘”；未写代码的蓝图节点显示「规划中」而非报错
- **无侵入与跨客户端通用**：外部仓库零 `.pipeline/` 污染；同时支持 Ghostty+tmux CLI（Claude Code / Codex / Antigravity）与桌面客户端（Cursor / Claude Desktop）
