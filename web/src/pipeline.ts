export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done'

export type NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error'
export type BoardViewMode = 'architecture' | 'tree'

export interface ErrorCase {
  condition: string
  code?: string
  message: string
  suggestion?: string
}

export interface NodeSpec {
  responsibility?: string
  inputs?: string[]
  outputs?: string[]
}

export interface NodeDetail {
  summary?: string
  files_changed?: string[]
  blocker?: string | null
}

export interface PipelineNode {
  id: string
  title: string
  kind?: NodeKind
  child_board_id?: string | null
  trigger?: string | null
  outcome?: string | null
  error_cases?: ErrorCase[]
  layer?: string | null
  module_path?: string | null
  current_task?: string | null
  assignee?: string | null
  status: NodeStatus
  position: { x: number; y: number }
  spec: NodeSpec
  detail: NodeDetail
  updated_at: string
}

export interface PipelineEdge {
  id: string
  source: string
  target: string
  label?: string
}

export interface PipelineBoard {
  board_id: string
  title: string
  description?: string
  view_mode?: BoardViewMode
  parent_board_id?: string | null
  parent_node_id?: string | null
  nodes: PipelineNode[]
  edges: PipelineEdge[]
  updated_at: string
}

export interface BoardsStore {
  version: 1
  project_name?: string
  boards: Record<string, PipelineBoard>
}

export type Snapshot = Pick<BoardsStore, 'project_name' | 'boards'>

export const statuses = {
  todo: { text: '待处理', color: '#8997aa' },
  in_progress: { text: '进行中', color: '#2563eb' },
  blocked: { text: '已阻塞', color: '#e33648' },
  done: { text: '已完成', color: '#0ba473' },
} satisfies Record<NodeStatus, { text: string; color: string }>
