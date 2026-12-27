import type { HarnessRun, PipelineBoard, RunSpan, RunStatus, SpanStatus, ToolKind } from './pipeline'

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
  running: '运行中',
  ok: '已通过',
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
  status: SpanStatus
  seqs: number[]
  spans: RunSpan[]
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

export function primaryBoardForRun(
  boards: Record<string, PipelineBoard>,
  run: HarnessRun,
): string | undefined {
  const counts = new Map<string, { count: number; firstSeq: number }>()
  for (const span of sortSpans(run.spans)) {
    if (!isSpanLinked(boards, span) || !span.board_id) continue
    const entry = counts.get(span.board_id)
    if (entry) {
      entry.count += 1
    } else {
      counts.set(span.board_id, { count: 1, firstSeq: span.seq })
    }
  }
  let best: { id: string; count: number; firstSeq: number } | undefined
  for (const [id, info] of counts) {
    if (!best || info.count > best.count || (info.count === best.count && info.firstSeq < best.firstSeq)) {
      best = { id, ...info }
    }
  }
  return best?.id
}

export function boardRunOverlay(
  board: PipelineBoard | undefined,
  run: HarnessRun | undefined,
): Map<string, NodeRunOverlay> {
  const map = new Map<string, NodeRunOverlay>()
  if (!board || !run) return map
  const nodeIds = new Set(board.nodes.map((n) => n.id))
  for (const span of sortSpans(run.spans)) {
    if (span.board_id !== board.board_id || !span.node_id || !nodeIds.has(span.node_id)) continue
    const existing = map.get(span.node_id)
    if (!existing) {
      map.set(span.node_id, { status: span.status, seqs: [span.seq], spans: [span] })
    } else {
      if (!existing.seqs.includes(span.seq)) existing.seqs.push(span.seq)
      existing.spans.push(span)
      if (SPAN_PRIORITY[span.status] > SPAN_PRIORITY[existing.status]) {
        existing.status = span.status
      }
    }
  }
  return map
}

export function formatOverlayBadge(overlay: NodeRunOverlay): string {
  const { seqs, status } = overlay
  const seqText =
    seqs.length === 1
      ? `#${seqs[0]}`
      : seqs.length === 2
        ? `#${seqs[0]},#${seqs[1]}`
        : `#${seqs[0]}–#${seqs[seqs.length - 1]}`
  return `${seqText} ${SPAN_STATUS_SYMBOLS[status]}`
}
