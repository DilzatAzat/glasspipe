import type {
  MacroPhase,
  MacroPhaseKind,
  ModuleActivity,
  TouchedModule,
  HarnessRun,
  PipelineBoard,
  RunSpan,
  RunStatus,
  SpanStatus,
  ToolKind,
} from './pipeline'

export const TOOL_KIND_LABELS: Record<ToolKind, string> = {
  mcp: 'MCP 工具',
  http: 'HTTP 接口',
  cli: 'CLI 命令',
  browser: '浏览器',
  llm: '大模型判断',
  file: '文件读写',
  feishu: '飞书交互',
  db: '数据库',
  other: '工具调用',
}

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  running: '进行中',
  ok: '已完成',
  error: '出错',
  cancelled: '已取消',
}

export const SPAN_STATUS_LABELS: Record<SpanStatus, string> = {
  running: '运行中',
  ok: '通过',
  retry: '重试',
  error: '出错',
  skipped: '跳过',
}

export const SPAN_STATUS_SYMBOLS: Record<SpanStatus, string> = {
  running: '●',
  ok: '✓',
  retry: '⟳',
  error: '!',
  skipped: '−',
}

const SPAN_PRIORITY: Record<SpanStatus, number> = {
  error: 4,
  running: 3,
  retry: 2,
  ok: 1,
  skipped: 0,
}

export interface NodeRunOverlay {
  status?: SpanStatus
  count: number
  retried?: boolean
}

export function sortRuns(runs: HarnessRun[] = []): HarnessRun[] {
  return [...runs].sort((a, b) => {
    const aRunning = a.status === 'running' ? 1 : 0
    const bRunning = b.status === 'running' ? 1 : 0
    if (bRunning !== aRunning) return bRunning - aRunning
    const ua = Date.parse(a.updated_at || a.started_at || '') || 0
    const ub = Date.parse(b.updated_at || b.started_at || '') || 0
    if (ub !== ua) return ub - ua
    const sa = Date.parse(a.started_at || '') || 0
    const sb = Date.parse(b.started_at || '') || 0
    return sb - sa
  })
}

export function sortSpans(spans: RunSpan[] = []): RunSpan[] {
  return [...spans].sort((a, b) => a.seq - b.seq)
}

export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) {
    const seconds = ms / 1000
    return `${seconds < 10 ? seconds.toFixed(1) : seconds.toFixed(1).replace(/\.0$/, '')}s`
  }
  const mins = Math.floor(ms / 60000)
  const secs = Math.round((ms % 60000) / 1000)
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function runDurationMs(run: HarnessRun): number | null {
  if (run.total_duration_ms != null && Number.isFinite(run.total_duration_ms)) {
    return run.total_duration_ms
  }
  const start = Date.parse(run.started_at || '')
  const end = run.ended_at ? Date.parse(run.ended_at) : NaN
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
    return end - start
  }
  const spanTotal = run.spans.reduce((acc, s) => acc + (s.duration_ms ?? 0), 0)
  if (spanTotal > 0) return spanTotal
  if (run.status === 'running' && Number.isFinite(start)) {
    return Math.max(0, Date.now() - start)
  }
  return null
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 15) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function isSpanLinked(boards: Record<string, PipelineBoard>, span: RunSpan): boolean {
  if (!span.board_id || !span.node_id) return false
  const board = boards[span.board_id]
  return !!board?.nodes.some((n) => n.id === span.node_id)
}

export function boardRunOverlay(
  board: PipelineBoard | undefined,
  run: HarnessRun | undefined,
  online = true,
): Map<string, NodeRunOverlay> {
  const map = new Map<string, NodeRunOverlay>()
  if (!board || !run) return map
  const nodeIds = new Set(board.nodes.map((n) => n.id))
  const seen = new Set<string>()
  for (const span of sortSpans(run.spans)) {
    if (span.board_id !== board.board_id || !span.node_id || !nodeIds.has(span.node_id)) continue
    if (seen.has(span.id)) continue
    seen.add(span.id)
    const existing = map.get(span.node_id)
    map.set(span.node_id, {
      status: span.status === 'running' && (!online || run.status !== 'running') ? undefined : span.status,
      count: (existing?.count ?? 0) + 1,
      retried: existing?.retried || span.status === 'retry',
    })
  }
  for (const mod of run.touched_modules ?? []) {
    if (mod.board_id === board.board_id && nodeIds.has(mod.node_id) && !map.has(mod.node_id))
      map.set(mod.node_id, { count: 0 })
  }
  return map
}

export function formatOverlayBadge({ status, count, retried }: NodeRunOverlay) {
  return [
    status === 'retry' ? '曾重试' : status ? SPAN_STATUS_LABELS[status] : '涉及',
    count ? `${count} 次` : '',
    retried && status !== 'retry' ? '曾重试' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

export type WorkRun = HarnessRun & Required<Pick<HarnessRun, 'macro_summary' | 'phases' | 'touched_modules'>>
type Boards = Record<string, PipelineBoard>
export const moduleKey = (m: TouchedModule) => JSON.stringify([m.board_id, m.node_id])
export const phaseStatus: Record<SpanStatus, string> = {
  running: '正在推进',
  ok: '已完成',
  retry: '重试',
  error: '出错卡住',
  skipped: '已跳过',
}
const phaseTitle: Record<MacroPhaseKind, string> = {
  explore: '调研与理解现状',
  implement: '改造核心代码',
  verify: '构建与测试验证',
  review: '复核改动',
  execute: '执行业务流程',
  other: '处理相关工作',
}
const activity: Record<MacroPhaseKind, ModuleActivity> = {
  explore: 'reading',
  implement: 'editing',
  verify: 'testing',
  review: 'reading',
  execute: 'running',
  other: 'running',
}
const activities: Record<ModuleActivity, [string, string]> = {
  reading: ['正在调研', '调研'],
  editing: ['正在改造', '改造'],
  testing: ['测试验证', '测试验证'],
  running: ['正在执行', '执行'],
  retry: ['重试', '重试'],
  error: ['出错', '出错'],
  ok: ['已完成', '已完成'],
}
export function activityLabel(m: TouchedModule, phase: MacroPhase, running: boolean) {
  return activities[m.activity][running && phase.status === 'running' ? 0 : 1]
}
export function focusPhase(phases: MacroPhase[]) {
  const latest = [...phases].reverse()
  return latest.find((p) => p.status === 'running') ?? latest.find((p) => p.status === 'error') ?? latest[0]
}

// Legacy session titles and tool summaries are diagnostic data, not phase copy.
function prose(value?: string | null) {
  const text = value?.trim() || ''
  // Server prose quotes module and stage names, which can include shell vocabulary.
  const outsideNames = text.replace(/「[^」]*」/g, '「」')
  return /[\r\n`|{}]|&&|(?:^|\s)(?:\$(?!\d)|[>#])|(?:^|[^\w])(?:exec_command|write_stdin|apply_patch|git|sed|rg|grep|cat|ls|cd|find|curl|bash|sh|zsh|npm|pnpm|yarn|npx|node|python3?|awk|head|tail|pwd|echo|make|cargo|go test|tsc)\b(?=\s|$|:|\()|\/(?:Users|tmp|home|var)\//i.test(
    outsideNames,
  )
    ? ''
    : text.replace(/\s+/g, ' ')
}
function classify(text: string): MacroPhaseKind | undefined {
  if (/git (show|log|diff|status)\b|\b(sed|rg|cat|grep)\b/i.test(text)) return 'explore'
  if (/测试|构建|验证|自检|检查|test|build|verify|lint|typecheck|\btsc\b/i.test(text)) return 'verify'
  if (/审查|复核|\breview/i.test(text)) return 'review'
  if (/改文件|写入|编辑|改造|修改|实现|修复|写文件|edit|write|patch|implement/i.test(text)) return 'implement'
  if (/调研|读文件|读代码|搜索|查看|分析|read|search|explore/i.test(text)) return 'explore'
}
function inferPhase(span: RunSpan): MacroPhaseKind {
  // Reading a test file is exploration, not a test run. Prefer explicit stage metadata.
  return classify(span.stage ?? '') ?? classify(span.tool_name) ?? classify(span.title) ?? 'execute'
}
function nodeLabel(node?: { short_title?: string; title: string }) {
  return node ? node.short_title?.trim() || node.title.trim() : ''
}
function modulesFromSpans(boards: Boards, spans: RunSpan[], kind: MacroPhaseKind) {
  const modules = new Map<string, TouchedModule>()
  for (const span of spans) {
    if (!span.board_id || !span.node_id) continue
    const b = boards[span.board_id],
      n = b?.nodes.find((n) => n.id === span.node_id)
    if (!n) continue
    const m: TouchedModule = {
      board_id: b.board_id,
      node_id: n.id,
      title: nodeLabel(n) || '未命名模块',
      dimension: b.dimension ?? (b.board_id === 'journey' ? 'journey' : 'architecture'),
      span_count: 1,
      activity: span.status === 'error' || span.status === 'retry' ? span.status : activity[kind],
    }
    const key = moduleKey(m),
      previous = modules.get(key)
    if (previous) {
      m.span_count += previous.span_count
      if (previous.activity === 'error') m.activity = 'error'
    }
    modules.set(key, m)
  }
  return [...modules.values()]
}
function legacyPhases(run: HarnessRun, boards: Boards): MacroPhase[] {
  const groups: { key: string; kind: MacroPhaseKind; spans: RunSpan[] }[] = []
  for (const span of sortSpans(run.spans)) {
    const kind = inferPhase(span)
    const key = run.source === 'session' ? kind : span.stage?.trim() || kind
    const last = groups.at(-1)
    if (last?.key === key) last.spans.push(span)
    else groups.push({ key, kind, spans: [span] })
  }
  // Keep the newest five phases distinct without dropping earlier calls.
  if (groups.length > 6) {
    const earlier = groups.splice(0, groups.length - 5)
    groups.unshift({ key: '前期工作', kind: 'other', spans: earlier.flatMap((g) => g.spans) })
  }
  return groups.map(({ key, kind, spans }, i) => {
    const status = spans.reduce<SpanStatus>(
      (best, s) => (SPAN_PRIORITY[s.status] > SPAN_PRIORITY[best] ? s.status : best),
      'skipped',
    )
    const display = run.source !== 'session' && /[\u4e00-\u9fff]/.test(key) && key.length <= 20 && prose(key)
    return {
      id: `legacy-${spans[0].id}`,
      seq: i + 1,
      kind,
      status,
      title: display || phaseTitle[kind],
      summary: '',
      modules: modulesFromSpans(boards, spans, kind),
      span_ids: spans.map((s) => s.id),
    }
  })
}
export function macroRun(run: HarnessRun, boards: Boards): WorkRun {
  function resolveModule(m: TouchedModule): TouchedModule {
    const node = boards[m.board_id]?.nodes.find((n) => n.id === m.node_id)
    const label = nodeLabel(node) || m.title?.trim() || '未命名模块'
    return label === m.title ? m : { ...m, title: label }
  }
  const hasServerPhases = !!run.phases?.length
  const phases = (
    hasServerPhases ? [...run.phases!].sort((a, b) => a.seq - b.seq) : legacyPhases(run, boards)
  ).map((p) => {
    const phase = {
      ...p,
      modules: [...new Map(p.modules.map((m) => [moduleKey(m), resolveModule(m)])).values()],
      detail: prose(p.detail),
      title: prose(p.title) || phaseTitle[p.kind],
    }
    return { ...phase, summary: prose(p.summary) }
  })
  const modules = new Map<string, TouchedModule>()
  for (const p of phases)
    for (const m of p.modules) {
      const key = moduleKey(m)
      modules.set(key, { ...m, span_count: m.span_count + (modules.get(key)?.span_count ?? 0) })
    }
  for (const m of run.touched_modules ?? []) modules.set(moduleKey(m), resolveModule(m))
  const summary = prose(run.macro_summary)
  return {
    ...run,
    harness: run.harness?.trim() || '本机助手',
    total_cost_label: run.total_cost_label?.trim() || null,
    macro_summary: summary,
    phases,
    touched_modules: [...modules.values()],
  }
}
export function linked(boards: Boards, m: TouchedModule) {
  return !!boards[m.board_id]?.nodes.some((n) => n.id === m.node_id)
}

// The result is derived from evidence, never the source command or a concatenated timeline.
export function presentRun(run: WorkRun) {
  const n = run.touched_modules.length
  const affected = n ? `涉及 ${n} 个模块` : '未匹配到地图模块'
  const failed = run.phases.filter((p) => p.status === 'error').at(-1)
  const phase = run.status === 'error' ? failed : focusPhase(run.phases)
  const object = phase?.modules.find((m) => m.activity === 'error') ?? phase?.modules[0]
  const subject =
    object && `${object.title}${phase!.modules.length > 1 ? `等 ${phase!.modules.length} 个模块` : ''}`
  const skipped = run.phases.filter((p) => p.status === 'skipped').length
  const completed = run.phases.filter(
    (p) => p.status === 'ok' || (run.status === 'ok' && p.status === 'retry'),
  ).length
  const outcome =
    run.status === 'error'
      ? `${failed?.title || '工作'}出错`
      : run.status === 'cancelled'
        ? '工作已取消'
        : run.status === 'running'
          ? phase?.status === 'running'
            ? `正在${phase.title}`
            : '工作进行中'
          : completed
            ? `已完成 ${completed} 个阶段`
            : '工作已结束'
  const result =
    run.status === 'running' || run.status === 'error'
      ? `${outcome} · ${subject || affected}`
      : `${outcome}，${affected}`
  const notes = [
    skipped && `跳过 ${skipped} 个阶段`,
    run.spans.some((s) => s.status === 'retry') && '曾重试',
    failed && run.status !== 'error' && '有阶段出错',
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    result,
    notes,
    label: run.status === 'error' ? subject || outcome : run.touched_modules[0]?.title || affected,
  }
}

export type PhaseChoice = Pick<MacroPhase, 'id' | 'span_ids'>
export function resolvePhase(run: WorkRun, choice?: PhaseChoice) {
  if (!choice) return focusPhase(run.phases)
  if (!choice.span_ids.length) return run.phases.find((p) => p.id === choice.id && !p.span_ids.length)
  const ids = new Set(choice.span_ids)
  return run.phases
    .map((p) => ({ p, score: p.span_ids.filter((id) => ids.has(id)).length }))
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)[0]?.p
}
