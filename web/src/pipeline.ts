export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done'

export type NodeKind = 'module' | 'page' | 'action' | 'branch' | 'outcome' | 'error'
export type BoardViewMode = 'architecture' | 'tree'
export const BOARD_DIMENSIONS = ['journey', 'architecture'] as const
export type BoardDimension = (typeof BOARD_DIMENSIONS)[number]
export const STATE_EFFECTS = ['navigate', 'return', 'inline', 'silent'] as const
export type StateEffect = (typeof STATE_EFFECTS)[number]

export interface TraceStep {
  stage: string
  title: string
  detail?: string
  anchor_id?: string
}

export interface ErrorCase {
  anchor_id?: string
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

export interface HumanNote {
  id: string
  text: string
  created_at: string
  resolved?: boolean
}

export type LiveActionKind = 'read' | 'edit' | 'write' | 'command' | 'search' | 'other'

export interface LiveAgentEvent {
  id: string
  agent: string
  action: LiveActionKind
  tool: string
  summary: string
  files: string[]
  timestamp: string
  is_live: boolean
}

export interface PipelineNode {
  state_effect?: StateEffect
  return_target?: string
  trace?: TraceStep[]
  planned?: boolean
  short_title?: string
  anchors?: CodeAnchor[]
  verified_at_commit?: string | null
  human_notes?: HumanNote[]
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
  status?: NodeStatus
  position?: { x: number; y: number }
  spec?: NodeSpec
  detail?: NodeDetail
  updated_at: string
}

export interface PipelineBoard {
  dimension?: BoardDimension
  board_id: string
  title: string
  description?: string
  synced_at_commit?: string | null
  view_mode?: BoardViewMode
  parent_board_id?: string | null
  parent_node_id?: string | null
  nodes: PipelineNode[]
  edges: PipelineEdge[]
  updated_at: string
}

export interface DetectedAgentProcess {
  pid: number
  agent: string
  cwd: string
  worktree?: string | null
  branch?: string | null
}

export interface RecentCommit {
  hash: string
  timestamp: string
  subject: string
  files: string[]
}

export interface NodeLiveActivity {
  is_actively_touched?: boolean
  live_events?: LiveAgentEvent[]
  dirty_files: string[]
  recent_files: string[]
  recent_commits: Omit<RecentCommit, 'files'>[]
  agents: string[]
  last_active_at: string | null
}

export interface LiveActivity {
  live_events?: LiveAgentEvent[]
  project_dir: string
  project_name: string
  scanned_at: string
  active_agents: DetectedAgentProcess[]
  worktrees: { path: string; branch: string | null; dirty_count: number; is_main: boolean }[]
  dirty_files: string[]
  recent_commits: RecentCommit[]
  recent_reports: { name: string; title?: string; updated_at: string }[]
  node_matches: Record<string, NodeLiveActivity>
}

export interface ResolveProjectResponse {
  project_id: string
  project_name: string
  project_dir: string | null
  is_demo: boolean
  created: boolean
  url: string
}

export interface ProjectsListResponse {
  default_project_id: string | null
  active_project_id: string | null
  projects: ProjectSummary[]
}

export interface ApiErrorBody {
  error: string
  code: string
  project_id?: string
  retryable?: boolean
}

export interface ProjectSummary {
  online?: boolean
  project_id: string
  project_name: string
  project_dir: string | null
  data_file: string | null
  is_demo: boolean
  is_active: boolean
  board_count: number
  node_count: number
  stale_count: number
  missing_count: number
}

export interface CodeAnchor {
  id?: string
  path: string
  symbol?: string
  text?: string
  note?: string
}

export type EdgeKind = 'flow' | 'branch' | 'merge' | 'call' | 'contains' | 'deploy' | 'guard'

export interface PipelineEdge {
  id: string
  source: string
  target: string
  label?: string
  kind?: EdgeKind
}

export type FreshnessState = 'ok' | 'stale' | 'missing' | 'unverified' | 'planned'

export interface ResolvedAnchor {
  anchor_id?: string
  path: string
  symbol?: string
  text?: string
  note?: string
  kind: 'file' | 'directory' | 'missing'
  exists: boolean
  focus_line?: number
  match_lines?: number[]
  shared_nodes?: Array<{ board_id: string; node_id: string; title: string }>
  issue?: string
}

export interface NodeFreshness {
  state: FreshnessState
  reason?: string
  baseline_commit?: string | null
  resolved_anchors: ResolvedAnchor[]
}

export interface FileReadResponse {
  kind: 'file'
  path: string
  abs_path: string
  language: string
  line_count?: number | null
  byte_truncated?: boolean
  start_line: number
  end_line: number
  focus_line?: number
  truncated: boolean
  content: string
  matches?: Array<{ line: number; preview: string; match_kind: 'text' | 'symbol' }>
}

export type DiscoveredEntryKind = 'http' | 'event' | 'cli' | 'page' | 'script'

export interface DiscoveredEntry {
  id: string
  kind: DiscoveredEntryKind
  label: string
  package_name?: string
  anchor: { path: string; line: number; symbol?: string; text?: string }
}

export interface DiscoveredLiteral {
  id: string
  message: string
  code?: string
  occurrences: Array<{ path: string; line: number }>
}

export interface ColdStartDiscovery {
  scanned_at: string
  file_count: number
  packages: Array<{ name: string; path: string }>
  entries: DiscoveredEntry[]
  error_literals: DiscoveredLiteral[]
}

export interface SearchHit {
  kind: 'node' | 'error_case' | 'discovered_entry' | 'discovered_literal'
  trace_index?: number
  request_revision?: number
  request_id?: string
  board_id?: string
  board_title?: string
  breadcrumb?: string[]
  node_id?: string
  node_title?: string
  node_kind?: NodeKind
  matched_field: string
  snippet: string
  anchor?: { path: string; line?: number; text?: string; symbol?: string }
}

export type IndexState = 'loading' | 'ready' | 'failed'

export interface SnapshotPayload {
  instance_id?: string
  stream_id?: string
  seq?: number
  index_state?: IndexState
  requests: AiRequest[]
  runs?: HarnessRun[]
  mcp_connected: boolean
  mcp_clients: string[]
  version: 1
  project_id: string
  project_name: string
  project_dir: string | null
  is_demo: boolean
  head_commit: string | null
  projects: ProjectSummary[]
  boards: Record<string, PipelineBoard>
  node_freshness: Record<string, NodeFreshness>
  cold_start: ColdStartDiscovery | null
  live_activity: LiveActivity | null
}
export const RUN_STATUSES = ['running', 'ok', 'error', 'cancelled'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const SPAN_STATUSES = ['running', 'ok', 'retry', 'error', 'skipped'] as const
export type SpanStatus = (typeof SPAN_STATUSES)[number]

export const TOOL_KINDS = ['mcp', 'http', 'cli', 'browser', 'llm', 'file', 'feishu', 'db', 'other'] as const
export type ToolKind = (typeof TOOL_KINDS)[number]

export interface RunSpan {
  id: string
  seq: number
  stage?: string
  tool_kind: ToolKind
  tool_name: string
  title: string
  input_summary?: string
  output_summary?: string
  decision_reason?: string
  status: SpanStatus
  board_id?: string | null
  node_id?: string | null
  files?: string[]
  duration_ms?: number | null
  cost_label?: string | null
  started_at: string
  ended_at?: string | null
}

export type MacroPhaseKind = (typeof MACRO_PHASE_KINDS)[number]
export const MACRO_PHASE_KINDS = ['explore', 'implement', 'verify', 'review', 'execute', 'other'] as const

export type ModuleActivity = 'reading' | 'editing' | 'testing' | 'running' | 'retry' | 'error' | 'ok'

export interface TouchedModule {
  inferred?: boolean
  board_id: string
  node_id: string
  /** Human-readable module label (short_title || title). */
  title: string
  dimension: BoardDimension
  activity: ModuleActivity
  span_count: number
}

export interface MacroPhase {
  detail?: string
  id: string // "PH-01"
  seq: number // 1-based macro phase order
  kind: MacroPhaseKind
  /** Clean human macro phase title — NEVER raw shell commands (e.g. "调研核心模块", "改造业务实现", "构建与测试验证"). */
  title: string
  /** 1-sentence human macro summary naming affected business modules. */
  summary: string
  status: SpanStatus
  modules: TouchedModule[]
  span_ids: string[]
  duration_ms?: number | null
  cost_label?: string | null
}

export interface HarnessRun {
  macro_summary?: string
  phases?: MacroPhase[]
  touched_modules?: TouchedModule[]
  id: string
  project_id: string
  source: 'api' | 'mcp' | 'session'
  harness: string
  title: string
  trigger?: string
  status: RunStatus
  summary?: string | null
  total_duration_ms?: number | null
  total_cost_label?: string | null
  spans: RunSpan[]
  started_at: string
  ended_at?: string | null
  updated_at: string
}
export type AiRequestState = 'open' | 'claimed' | 'review' | 'done'
export interface AiRequest {
  id: string
  project_id: string
  board_id: string
  board_title: string
  node_id: string
  node_title: string
  error_case_index: number | null
  scope_label: string
  target_message?: string | null
  instruction: string
  anchors: CodeAnchor[]
  state: AiRequestState
  claimed_by?: string | null
  result_summary?: string | null
  base_commit?: string | null
  files_changed?: string[]
  revision?: number
  created_at: string
  updated_at: string
}
export interface FileDiffResponse {
  path: string
  base_commit: string | null
  has_changes: boolean
  truncated: boolean
  diff: string
  stats: { additions: number; deletions: number }
}
