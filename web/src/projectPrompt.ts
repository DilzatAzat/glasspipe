import type { SnapshotPayload } from './pipeline'

export function projectPrompt(s: SnapshotPayload) {
  const selector = JSON.stringify({ project_id: s.project_id, project_dir: s.project_dir ?? undefined })
  return `先用 get_cold_start_context(${selector}) 核对项目，不匹配就停止。后续每次 MCP 调用都传 project_id: ${JSON.stringify(s.project_id)}。尚未接入时，可运行 glasspipe setup 配置客户端，或用 glasspipe mcp 启动 stdio 服务。`
}
