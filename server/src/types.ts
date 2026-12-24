// Shared data schema. Must stay in sync with docs/CONTRACT.md §3.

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
  title: string;
  assignee?: string | null;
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
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updated_at: string;
}

export interface BoardsStore {
  version: 1;
  boards: Record<string, PipelineBoard>;
}
