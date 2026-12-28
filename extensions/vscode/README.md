# Glasspipe for VS Code / Cursor

在编辑器侧边栏查看当前工作区的 Glasspipe 项目地图：用户全流程、系统架构、AI 工作记录。点「看源码」后可以用「在编辑器打开」直接跳到对应行。

在侧边栏里可以直接完成整个流程，不用打开浏览器：

- 选中步骤后点「提要求」写下修改要求，标记给 AI 或复制到 AI 对话；在工作记录里也可以「干涉此模块」「请 AI 修复」「提后续要求」。
- 点「审改动」查看 `git diff`，再选「确认通过」或「还要再改」。
- 在「更多」菜单里「重新扫描代码线索」；在工作记录里删除自己上报的记录（AI 会话自动采集的记录不能删除）。
- 复制给 AI 的 HTTP / MCP 片段使用本机服务地址 `http://127.0.0.1:<端口>`。

示例项目始终只读。顶栏和「更多」菜单里的「在浏览器打开」只是可选入口，会打开同一个项目页面。

## 前提

- 本机已安装 glasspipe CLI 1.3 或更高版本：`npm install -g glasspipe`
- VS Code 1.85+ 或基于它的 Cursor

## 使用

1. 打开一个本机文件夹，点击活动栏的 Glasspipe 图标。
2. 扩展会运行 `glasspipe --json --no-open -- <文件夹>`，启动或复用本机共享服务，再在侧边栏显示该文件夹的地图。
3. 多根工作区：默认跟随活动编辑器所在的文件夹；用「Glasspipe：选择工作区文件夹」可以固定一个文件夹，再选「跟随活动编辑器」可以恢复自动跟随。

命令：

| 命令 | 作用 |
| --- | --- |
| `Glasspipe: 在浏览器中打开项目地图` | 用默认浏览器打开当前文件夹的项目页 |
| `Glasspipe: 刷新项目地图` | 重新连接当前文件夹 |
| `Glasspipe: 选择工作区文件夹` | 多根工作区中选择或固定文件夹 |

设置（仅用户级生效，工作区设置不会改变要运行的程序）：

| 设置 | 说明 |
| --- | --- |
| `glasspipe.cliPath` | CLI 可执行文件的绝对路径。留空时从 `PATH` 查找 |
| `glasspipe.port` | 可选的本机服务端口，对应 `glasspipe --port` |

## 安全边界

- 未受信任的工作区、远程工作区（SSH / WSL / 容器）和虚拟文件夹不会运行 CLI。
- 只用 `execFile`（不经过 shell）运行经过校验的绝对路径 CLI；工作区内的脚本、相对 `PATH` 条目一律跳过。
- CLI 返回的 `project_dir` 必须等于文件夹的真实路径，地址必须是 `http://127.0.0.1:<端口>/?project=<编号>`，否则拒绝连接。
- 侧边栏页面没有网络权限（CSP `connect-src 'none'`）。所有读写都经扩展转发：读取限于固定的几类数据，写入只有五种（新建、更新、删除修改要求，重新扫描，删除非会话工作记录）。项目编号由扩展注入，页面传来的项目编号、额外字段和超过 64 KB 的内容都会被拒绝。
- 写入失败且结果不明（例如连接中断）时不会自动重试，请刷新后核对再操作。
- 「在编辑器打开」会再次校验路径：拒绝绝对路径、`..`、`.git`、`node_modules`、`.env*`、密钥类文件，以及通过软链接跳出文件夹的路径。
- 关闭视图或切换文件夹只释放本窗口的连接，不会停止共享服务。需要停止时运行 `glasspipe stop`。

## 从源码构建

```sh
npm install --prefix web
npm install --prefix extensions/vscode
npm run package:vscode   # 产出 extensions/vscode/glasspipe-1.3.0.vsix
npm run test:vscode
```

安装：`code --install-extension extensions/vscode/glasspipe-1.3.0.vsix`（Cursor 使用 `cursor --install-extension`）。
