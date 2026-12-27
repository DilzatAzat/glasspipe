// Shared data schema. Must stay in sync with docs/CONTRACT.md §2 (V0.6).

export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export const NODE_STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const;

export type NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error';

export const NODE_KINDS = ['module', 'page', 'action', 'branch', 'outcome', 'error'] as const;

export type BoardViewMode = 'architecture' | 'tree';

export const BOARD_VIEW_MODES = ['architecture', 'tree'] as const;

/** Code location a node is about (docs/CONTRACT.md §2.1). */
export interface CodeAnchor {
  id?: string;
  /** One repo-relative file or directory; never "a + b". */
  path: string;
  /** Function, class, constant, component or route symbol. */
  symbol?: string;
  /** Exact literal in the source, e.g. an error message or event key. */
  text?: string;
  note?: string;
}

export type EdgeKind = 'flow' | 'branch' | 'merge' | 'call' | 'contains' | 'deploy' | 'guard';

export const EDGE_KINDS = ['flow', 'branch', 'merge', 'call', 'contains', 'deploy', 'guard'] as const;

export interface ErrorCase {
  /** Exact condition that triggers the error, e.g. "File exceeds 20 MB". */
  condition: string;
  /** HTTP status or internal code, e.g. "413", "ZIP_SLIP". */
  code?: string;
  /** Exact user-facing message. */
  message: string;
  /** Recovery guidance shown to the user or agent. */
  suggestion?: string;
  /** Links the error to one of node.anchors. */
  anchor_id?: string;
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
  /** Display form of anchors ("a + b"); anchors are authoritative. */
  module_path?: string | null;
  anchors?: CodeAnchor[];
  /** HEAD when this node's anchors were last verified or updated. */
  verified_at_commit?: string | null;
  /** Blueprint node: designed, not implemented yet (docs/CONTRACT.md §1.1). */
  planned?: boolean;
  /** Concise card label when the title is long. */
  short_title?: string;
  /** Board to drill down into from this node. */
  child_board_id?: string | null;
  /** User action, event or API call that triggers this node. */
  trigger?: string | null;
  /** Success output, UI state or side effect this node produces. */
  outcome?: string | null;
  error_cases?: ErrorCase[];
  human_notes?: HumanNote[];
  /** What this step does to the user's state (docs/CONTRACT.md §5.1). Missing means "navigate". */
  state_effect?: StateEffect;
  /** Where a state_effect "return" lands, e.g. "首页", "待命". */
  return_target?: string;
  /** Ordered behind-the-scenes steps shown as the white-box timeline. */
  trace?: TraceStep[];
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
  kind?: EdgeKind;
}

export interface PipelineBoard {
  board_id: string;
  title: string;
  description?: string;
  /** Missing means "architecture". */
  view_mode?: BoardViewMode;
  /**
   * Which of the two top-level views this board belongs to (docs/CONTRACT.md §5.1).
   * Missing: "journey" when board_id is "journey", otherwise "architecture".
   */
  dimension?: BoardDimension;
  parent_board_id?: string | null;
  parent_node_id?: string | null;
  /** HEAD when the board was last synced. */
  synced_at_commit?: string | null;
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

// ---------------------------------------------------------------------------
// V0.6: projects, anchor freshness, cold start, search (docs/CONTRACT.md §1, §3-5)
// ---------------------------------------------------------------------------

export interface ProjectSummary {
  project_id: string;
  project_name: string;
  project_dir: string | null;
  data_file: string | null;
  is_demo: boolean;
  /** Legacy: the active project. Daemon: alias of "is the default project". */
  is_active: boolean;
  /** False when the registered directory is not reachable (daemon lists it, disabled). */
  online?: boolean;
  board_count: number;
  node_count: number;
  stale_count: number;
  missing_count: number;
}

export type FreshnessState = 'ok' | 'stale' | 'missing' | 'unverified' | 'planned';

export interface ResolvedAnchor {
  anchor_id?: string;
  path: string;
  symbol?: string;
  text?: string;
  note?: string;
  kind: 'file' | 'directory' | 'missing';
  exists: boolean;
  focus_line?: number;
  match_lines?: number[];
  shared_nodes?: Array<{ board_id: string; node_id: string; title: string }>;
  issue?: string;
}

export interface NodeFreshness {
  state: FreshnessState;
  reason?: string;
  baseline_commit?: string | null;
  resolved_anchors: ResolvedAnchor[];
}

export type DiscoveredEntryKind = 'http' | 'event' | 'cli' | 'page' | 'script';

export interface DiscoveredEntry {
  id: string;
  kind: DiscoveredEntryKind;
  label: string;
  package_name?: string;
  anchor: { path: string; line: number; symbol?: string; text?: string };
}

export interface DiscoveredLiteral {
  id: string;
  message: string;
  code?: string;
  occurrences: Array<{ path: string; line: number }>;
}

export interface ColdStartDiscovery {
  scanned_at: string;
  file_count: number;
  packages: Array<{ name: string; path: string }>;
  entries: DiscoveredEntry[];
  error_literals: DiscoveredLiteral[];
}

export interface SearchHit {
  kind: 'node' | 'error_case' | 'discovered_entry' | 'discovered_literal';
  board_id?: string;
  board_title?: string;
  breadcrumb?: string[];
  node_id?: string;
  node_title?: string;
  node_kind?: NodeKind;
  matched_field: string;
  snippet: string;
  anchor?: { path: string; line?: number; text?: string; symbol?: string };
}

export interface SnapshotPayload {
  version: 1;
  project_id: string;
  project_name: string;
  project_dir: string | null;
  is_demo: boolean;
  head_commit: string | null;
  projects: ProjectSummary[];
  boards: Record<string, PipelineBoard>;
  node_freshness: Record<string, NodeFreshness>;
  cold_start: ColdStartDiscovery | null;
  live_activity: LiveActivity | null;
  /** Newest first, at most 50 (docs/CONTRACT.md §1.4). */
  requests: AiRequest[];
  /** True once at least one MCP client initialized a session with this process. */
  mcp_connected: boolean;
  /** Client names seen in MCP initialize, e.g. ["claude-code", "codex"]. */
  mcp_clients: string[];
  /** Harness runs, newest first: persisted runs plus runs synthesized from local AI sessions. */
  runs: HarnessRun[];
  /** V1.3 stream identity (docs/CONTRACT.md §7.2.3): new every process start. */
  instance_id?: string;
  /** New every time the project's context is (re)built. */
  stream_id?: string;
  /** Last published sequence number of this project's stream. */
  seq?: number;
  /** Background indexing state of the project (cold-start scan + freshness). */
  index_state?: IndexState;
}

export type IndexState = 'loading' | 'ready' | 'failed';

export type AiRequestState = 'open' | 'claimed' | 'review' | 'done';
export const AI_REQUEST_STATES = ['open', 'claimed', 'review', 'done'] as const;

/** A change an engineer marked on the map for an AI agent (docs/CONTRACT.md §1.3). */
export interface AiRequest {
  id: string;
  project_id: string;
  board_id: string;
  board_title: string;
  node_id: string;
  node_title: string;
  error_case_index: number | null;
  scope_label: string;
  target_message?: string | null;
  instruction: string;
  anchors: CodeAnchor[];
  state: AiRequestState;
  claimed_by?: string | null;
  result_summary?: string | null;
  /** HEAD when the request was created, re-stamped on each claim: the review diff baseline. */
  base_commit?: string | null;
  /** Files the agent reported changing in complete_request. */
  files_changed?: string[];
  /** Starts at 1 and increases on every change; PATCH may pass expected_revision. */
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface FileDiffResponse {
  path: string;
  base_commit: string | null;
  has_changes: boolean;
  truncated: boolean;
  diff: string;
  stats: { additions: number; deletions: number };
}

export interface FileReadResponse {
  kind: 'file';
  path: string;
  abs_path: string;
  language: string;
  line_count: number;
  start_line: number;
  end_line: number;
  focus_line?: number;
  truncated: boolean;
  content: string;
  matches?: Array<{ line: number; preview: string; match_kind: 'text' | 'symbol' }>;
}

// ---------------------------------------------------------------------------
// V1.1 two dimensions, state-machine semantics, white-box trace (docs/CONTRACT.md §5)
// ---------------------------------------------------------------------------

export type BoardDimension = 'journey' | 'architecture';
export const BOARD_DIMENSIONS = ['journey', 'architecture'] as const;

export type StateEffect = 'navigate' | 'return' | 'inline' | 'silent';
export const STATE_EFFECTS = ['navigate', 'return', 'inline', 'silent'] as const;

export interface TraceStep {
  /** Stage tag, e.g. "前端界面" | "飞书入口" | "接口路由" | "意图判断" | "核心服务" | "数据存储" | "外部服务" | "用户看到". */
  stage: string;
  /** What happens at this step, in plain words. */
  title: string;
  /** Optional detail: HTTP route, card type, condition, table… */
  detail?: string;
  /** One of node.anchors[].id, so the step opens the code at that line. */
  anchor_id?: string;
}

/** Explicit dimension, else inferred from the board id (docs/CONTRACT.md §5.1). */
export function boardDimension(board: Pick<PipelineBoard, 'board_id' | 'dimension'>): BoardDimension {
  return board.dimension ?? (board.board_id === 'journey' ? 'journey' : 'architecture');
}

// ---------------------------------------------------------------------------
// V1.2 Harness runtime white-box (docs/CONTRACT.md §6)
// ---------------------------------------------------------------------------

export type RunStatus = 'running' | 'ok' | 'error' | 'cancelled';
export const RUN_STATUSES = ['running', 'ok', 'error', 'cancelled'] as const;

export type SpanStatus = 'running' | 'ok' | 'retry' | 'error' | 'skipped';
export const SPAN_STATUSES = ['running', 'ok', 'retry', 'error', 'skipped'] as const;

export type ToolKind = 'mcp' | 'http' | 'cli' | 'browser' | 'llm' | 'file' | 'feishu' | 'db' | 'other';
export const TOOL_KINDS = ['mcp', 'http', 'cli', 'browser', 'llm', 'file', 'feishu', 'db', 'other'] as const;

export type RunSource = 'api' | 'mcp' | 'session';
export const RUN_SOURCES = ['api', 'mcp', 'session'] as const;

/** One tool invocation (or decision) inside a run. */
export interface RunSpan {
  /** e.g. "SP-01". */
  id: string;
  /** 1-based execution order. */
  seq: number;
  stage?: string;
  tool_kind: ToolKind;
  /** e.g. "POST /v3/task", "Playwright.click", "Edit". */
  tool_name: string;
  title: string;
  /** Secret-redacted key input. */
  input_summary?: string;
  /** Secret-redacted key output or error. */
  output_summary?: string;
  /** Why this branch or tool was chosen. */
  decision_reason?: string;
  status: SpanStatus;
  board_id?: string | null;
  node_id?: string | null;
  /** Repo-relative paths relevant to this step. */
  files?: string[];
  duration_ms?: number | null;
  /** e.g. "12 credits", "1.8k tokens". */
  cost_label?: string | null;
  started_at: string;
  ended_at?: string | null;
  /**
   * Internal, local session steps only: the macro kind of the full command, classified when
   * the session log was read. Stripped before any response or broadcast.
   */
  kind_hint?: MacroPhaseKind;
}

/** One execution of a harness, agent session or pipeline. */
export interface HarnessRun {
  /** "RUN-01", or "session-<agent>" for runs synthesized from local AI sessions. */
  id: string;
  project_id: string;
  source: RunSource;
  /** e.g. "AuditBot E2E", "Claude Code", "Codex". */
  harness: string;
  title: string;
  trigger?: string;
  status: RunStatus;
  summary?: string | null;
  total_duration_ms?: number | null;
  total_cost_label?: string | null;
  spans: RunSpan[];
  started_at: string;
  ended_at?: string | null;
  updated_at: string;
  /** Computed on read (docs/CONTRACT.md §6.4): one line of what the run is doing. Never stored. */
  macro_summary?: string;
  /** Computed on read: consecutive steps grouped into human work phases. Never stored. */
  phases?: MacroPhase[];
  /** Computed on read: map modules the run touched, deduplicated, with their dominant activity. */
  touched_modules?: TouchedModule[];
}

// ---------------------------------------------------------------------------
// V1.2.1 macro work white-box (docs/CONTRACT.md §6.4)
// ---------------------------------------------------------------------------

export type MacroPhaseKind = 'explore' | 'implement' | 'verify' | 'review' | 'execute' | 'other';
export const MACRO_PHASE_KINDS = ['explore', 'implement', 'verify', 'review', 'execute', 'other'] as const;

export type ModuleActivity = 'reading' | 'editing' | 'testing' | 'running' | 'retry' | 'error' | 'ok';
export const MODULE_ACTIVITIES = ['reading', 'editing', 'testing', 'running', 'retry', 'error', 'ok'] as const;

export interface TouchedModule {
  board_id: string;
  node_id: string;
  /** Module label: short_title || title. */
  title: string;
  dimension: BoardDimension;
  activity: ModuleActivity;
  span_count: number;
  /**
   * True when the module was matched by its nearest directory because no anchor covers the
   * files (the map does not cover them yet). Omitted for exact matches.
   */
  inferred?: boolean;
}

export interface MacroPhase {
  /** "PH-01". */
  id: string;
  /** 1-based phase order. */
  seq: number;
  kind: MacroPhaseKind;
  /** Plain-language phase title; never a raw shell command. */
  title: string;
  /** One sentence naming the affected modules. */
  summary: string;
  status: SpanStatus;
  modules: TouchedModule[];
  span_ids: string[];
  duration_ms?: number | null;
  cost_label?: string | null;
  /** Full sentence for a tooltip: modules named, files not on the map, failures. */
  detail?: string;
}

/** Server -> browser WebSocket messages (docs/CONTRACT.md §1.4, §5, §6). */
export type WsMessage =
  | ({ type: 'snapshot'; timestamp: string } & SnapshotPayload)
  | { type: 'board_updated'; project_id: string; timestamp: string; [key: string]: unknown }
  | { type: 'activity_updated'; project_id: string; timestamp: string; [key: string]: unknown }
  | { type: 'requests_updated'; project_id: string; requests: AiRequest[]; projects: ProjectSummary[]; timestamp: string }
  | { type: 'runs_updated'; project_id: string; runs: HarnessRun[]; timestamp: string }
  | { type: 'pong'; timestamp: string };
