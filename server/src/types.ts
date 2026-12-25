// Shared data schema. Must stay in sync with docs/CONTRACT.md §2 (V0.5).

export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export const NODE_STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const;

export type NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error';

export const NODE_KINDS = ['module', 'page', 'action', 'branch', 'outcome', 'error'] as const;

export type BoardViewMode = 'architecture' | 'tree';

export const BOARD_VIEW_MODES = ['architecture', 'tree'] as const;

export interface ErrorCase {
  /** Exact condition that triggers the error, e.g. "File exceeds 20 MB". */
  condition: string;
  /** HTTP status or internal code, e.g. "413", "ZIP_SLIP". */
  code?: string;
  /** Exact user-facing message. */
  message: string;
  /** Recovery guidance shown to the user or agent. */
  suggestion?: string;
}

/** Optimization request a person left on a node; agents read these over MCP. */
export interface HumanNote {
  id: string;
  text: string;
  created_at: string;
  resolved?: boolean;
}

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
  /** Node role; missing means "module". */
  kind?: NodeKind;
  /** Architectural layer / column, e.g. "Client", "Gateway", "Core", "Storage". */
  layer?: string | null;
  /** Source path owned by the module, e.g. "server/src/mcpHttp.ts". */
  module_path?: string | null;
  /** Board to drill down into from this node. */
  child_board_id?: string | null;
  /** User action, event or API call that triggers this node. */
  trigger?: string | null;
  /** Success output, UI state or side effect this node produces. */
  outcome?: string | null;
  error_cases?: ErrorCase[];
  human_notes?: HumanNote[];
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
  /** Missing means "architecture". */
  view_mode?: BoardViewMode;
  parent_board_id?: string | null;
  parent_node_id?: string | null;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  updated_at: string;
}

export interface BoardsStore {
  version: 1;
  project_name?: string;
  boards: Record<string, PipelineBoard>;
}

// ---------------------------------------------------------------------------
// V0.4 live activity overlay. Runtime only: never written to boards.json.
// ---------------------------------------------------------------------------

export interface DetectedAgentProcess {
  pid: number;
  /** Normalized name: "claude" | "codex" | "antigravity" | "cursor" | "aider" | ... */
  agent: string;
  /** Working directory inside project_dir or one of its worktrees. */
  cwd: string;
  /** Worktree basename when running in a secondary worktree; null in the main one. */
  worktree?: string | null;
  branch?: string | null;
}

export interface RecentCommit {
  hash: string;
  timestamp: string;
  subject: string;
  /** Repo-relative paths touched by the commit. */
  files: string[];
}

export type LiveActionKind = 'read' | 'edit' | 'write' | 'command' | 'search' | 'other';

export const LIVE_ACTION_KINDS = ['read', 'edit', 'write', 'command', 'search', 'other'] as const;

/** One tool call read from a Claude Code or Codex session log. */
export interface LiveAgentEvent {
  id: string;
  agent: string;
  action: LiveActionKind;
  /** Raw tool name, e.g. "Edit", "Bash", "exec_command". */
  tool: string;
  /** Secret-redacted description, at most 140 characters. */
  summary: string;
  /** Repo-relative paths the call touched or referenced. */
  files: string[];
  timestamp: string;
  /** Timestamp within the last 90 seconds. */
  is_live: boolean;
}

export interface NodeLiveActivity {
  dirty_files: string[];
  recent_files: string[];
  recent_commits: Array<{ hash: string; subject: string; timestamp: string }>;
  agents: string[];
  last_active_at: string | null;
  /** Tool calls touching this node, newest first, at most 8. */
  live_events?: LiveAgentEvent[];
  /** Dirty files, or a tool call in the last 90 seconds. */
  is_actively_touched?: boolean;
}

export interface LiveActivity {
  project_dir: string;
  project_name: string;
  scanned_at: string;
  active_agents: DetectedAgentProcess[];
  worktrees: Array<{ path: string; branch: string | null; dirty_count: number; is_main: boolean }>;
  dirty_files: string[];
  recent_commits: RecentCommit[];
  recent_reports: Array<{ name: string; title?: string; updated_at: string }>;
  /** Newest tool calls across this project's sessions, at most 25. */
  live_events?: LiveAgentEvent[];
  /** Keyed by `${board_id}:${node_id}`. */
  node_matches: Record<string, NodeLiveActivity>;
}
