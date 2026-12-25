// Shared data schema. Must stay in sync with docs/CONTRACT.md §3 (V0.2).

export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export const NODE_STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const;

export interface NodeSpec {
  responsibility?: string;
  inputs?: string[];
  outputs?: string[];
}

export interface NodeDetail {
  summary?: string;
  files_changed?: string[];
  blocker?: string | null;
}

export interface Position {
  x: number;
  y: number;
}

export interface PipelineNode {
  id: string;
  /** Architecture module name. */
  title: string;
  /** Architectural layer / column, e.g. "Client", "Gateway", "Core", "Storage". */
  layer?: string | null;
  /** Source path owned by the module, e.g. "server/src/mcpHttp.ts". */
  module_path?: string | null;
  /** Agent currently working on the module; null when nobody holds it. */
  assignee?: string | null;
  /** Short live description of what the assignee is doing right now. */
  current_task?: string | null;
  status: NodeStatus;
  position: Position;
  spec: NodeSpec;
  detail: NodeDetail;
  updated_at: string;
}

export interface PipelineEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface PipelineBoard {
  board_id: string;
  title: string;
  description?: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updated_at: string;
}

export interface BoardsStore {
  version: 1;
  project_name?: string;
  boards: Record<string, PipelineBoard>;
}
