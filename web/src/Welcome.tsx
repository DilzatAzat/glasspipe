import { Boxes, PencilRuler } from 'lucide-react'
import type { SnapshotPayload } from './pipeline'
import { CopyButton } from './CodePreview'
import { projectPrompt } from './projectPrompt'
import { useHost } from './host'

export function Welcome({ snapshot: s }: { snapshot: SnapshotPayload }) {
  const scan = s.cold_start
  // Webview pages have no daemon origin; only stdio setup applies there.
  const ide = useHost().capabilities.mode === 'ide'
  const api = window.location.origin
  const query = `?project_id=${encodeURIComponent(s.project_id)}`
  const mcp = `${api}/mcp`
  const scope = projectPrompt(s)
  const draw = '用 Glasspipe 画出这个项目的用户全流程和系统架构，从每个入口标到结果，说明幕后经过哪些步骤'
  const plan = '我想在 Glasspipe 先梳理一下我们要做的 [系统/功能] 框架和分支流程，先画蓝图暂不写代码'
  const once = `${draw}。项目 ${s.project_name}（${s.project_dir}）。先用 GET ${api}/api/boards${query} 确认当前项目 ID 为 ${s.project_id}，不一致就停止。只读分析仓库，返回 {version:1,boards:{journey:…,live:…}} JSON 供我审核，不直接写磁盘。每张图含 board_id,dimension,title,view_mode,nodes,edges；journey 用 dimension:journey、view_mode:tree，画全一级操作，通过 child_board_id 关联子图展示触发、判断、成功和失败；live 用 dimension:architecture、view_mode:architecture，梳理业务模块及真实调用关系。节点用 id,title,short_title,kind,trigger,outcome,anchors:[{id,path,text或symbol}],error_cases:[{condition,message,anchor_id}]，保留真实原文，注明 state_effect (navigate/return/inline/silent)、return_target 和 trace:[{stage,title,detail,anchor_id}]。边用 id,source,target,kind,label，旁路用 guard。只描述有依据的关系，不修改业务代码。`
  return (
    <main className="welcome">
      <h1>欢迎接入 {s.project_name}，你想先做什么？</h1>
      <p>
        {s.index_state === 'loading'
          ? '正在读取项目线索，请稍候。'
          : s.index_state === 'failed'
            ? ide
              ? '暂时无法读取项目线索，可在浏览器中重新扫描。'
              : '暂时无法读取项目线索，可在更多菜单中重试。'
            : scan &&
              `已在本地识别 ${scan.entries.length} 个代码入口与 ${scan.error_literals.length} 条报错线索。`}
        不会自动改动你的业务代码。
      </p>
      <div className="options">
        <section>
          <Boxes size={30} />
          <h2>已有代码，快速生成项目框架图</h2>
          <p>从入口到每个结果，沿着真实代码走一遍。</p>
          <blockquote>{draw}</blockquote>
          <CopyButton text={`${scope}\n${draw}`} label="复制给 AI" />
          {s.mcp_connected ? (
            <p className="connected">● MCP 已连接 {s.mcp_clients.join(' / ')}</p>
          ) : (
            <details>
              <summary>MCP 未连接 · 复制客户端配置</summary>
              <p>
                推荐先运行 <code>glasspipe setup</code>，为已安装的 Codex、Claude Code、Cursor 和 Antigravity
                一键配置 stdio MCP。手动配置时使用 <code>glasspipe mcp</code>。
              </p>
              <CopyButton label="复制 setup 命令" text="glasspipe setup" />
              {!ide && (
                <>
                  <p>
                    仅支持 HTTP 时，使用共享地址 <code>{mcp}</code>，调用工具时再指定项目。
                  </p>
                  <div className="row wrap">
                    {Object.entries({
                      Claude: `claude mcp add --transport http glasspipe-http "${mcp}"`,
                      Codex: `codex mcp add glasspipe-http --url "${mcp}"`,
                      Cursor: JSON.stringify({ mcpServers: { 'glasspipe-http': { url: mcp } } }, null, 2),
                    }).map(([label, text]) => (
                      <CopyButton key={label} label={label} text={text} />
                    ))}
                  </div>
                </>
              )}
            </details>
          )}
          {!ide && (
            <details>
              <summary>不用 MCP？复制单次整仓建图指令</summary>
              <CopyButton text={once} label="复制整仓指令" />
            </details>
          )}
        </section>
        <section>
          <PencilRuler size={30} />
          <h2>新项目 / 新功能，先梳理框架蓝图</h2>
          <p>和 AI 先理清模块和分支，再指着具体步骤让它实现。</p>
          <blockquote>{plan}</blockquote>
          <CopyButton text={`${scope}\n${plan}`} label="复制蓝图要求" />
          <p>把 [系统/功能] 换成你想做的内容即可。</p>
        </section>
      </div>
    </main>
  )
}
