import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { CodePreview, CopyButton } from './CodePreview'
import type { BoardActions } from './useBoards'
import { location } from './anchors'
import type { SearchHit, SnapshotPayload } from './pipeline'

const filters = {
  all: '全部',
  http: 'HTTP',
  event: '事件',
  cli: 'CLI',
  page: '页面',
  script: '脚本',
  error: '报错原文',
}
export function Discovery({
  snapshot,
  choose,
  rescan,
  selected,
}: {
  snapshot: SnapshotPayload
  choose: (hit: SearchHit) => void
  rescan: () => Promise<void>
  selected?: SearchHit
}) {
  const [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const scan = snapshot.cold_start
  if (snapshot.is_demo) return <main className="empty">示例 · 只读</main>
  async function refresh() {
    setBusy(true)
    setError('')
    try {
      await rescan()
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法重新扫描')
    } finally {
      setBusy(false)
    }
  }
  const entries = scan?.entries.filter((e) => filter === 'all' || filter === e.kind) ?? []
  const errors = filter === 'all' || filter === 'error' ? (scan?.error_literals ?? []) : []
  return (
    <main className="workspace discovery">
      <div className="workspace-title">
        <div className="row">
          <h1>扫描发现</h1>
          <button className="btn small" disabled={busy} onClick={refresh}>
            <RefreshCw size={14} />
            {busy ? '扫描中' : '重新扫描'}
          </button>
        </div>
        <p>
          {scan && (scan.entries.length || scan.error_literals.length)
            ? '已识别真实业务入口与报错索引 · 行为路径待梳理'
            : '尚未识别入口，可重新扫描项目。'}
        </p>
        <div className="filters row wrap">
          {Object.entries(filters).map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
      </div>
      <div className="reading">
        {!!entries.length && <h3>入口 · {entries.length}</h3>}
        {entries.map((e) => (
          <button
            key={e.id}
            className="discovery-item"
            aria-pressed={selected?.snippet === e.label}
            onClick={() =>
              choose({
                kind: 'discovered_entry',
                snippet: e.label,
                matched_field: 'cold_start',
                anchor: e.anchor,
              })
            }
          >
            <small>
              {filters[e.kind]} {e.package_name}
            </small>
            <strong>{e.label}</strong>
            <code>{location(e.anchor.path, e.anchor.line)}</code>
          </button>
        ))}
        {!!errors.length && <h3>报错原文 · {errors.length}</h3>}
        {errors.map((e) => (
          <button
            key={e.id}
            className="discovery-item"
            aria-pressed={selected?.snippet === e.message}
            onClick={() =>
              choose({
                kind: 'discovered_literal',
                snippet: e.message,
                matched_field: 'cold_start',
                anchor: { ...e.occurrences[0], text: e.message },
              })
            }
          >
            <small>
              {e.code} 命中 {e.occurrences.length} 处
            </small>
            <strong>{e.message}</strong>
            {e.occurrences[0] && <code>{location(e.occurrences[0].path, e.occurrences[0].line)}</code>}
          </button>
        ))}
        {!errors.length && !entries.length && <p className="empty">此分类暂无结果。</p>}
      </div>
    </main>
  )
}

export function DiscoveryDetail({
  hit,
  snapshot,
  projectRequest,
}: {
  hit: SearchHit
  snapshot: SnapshotPayload
  projectRequest: BoardActions['projectRequest']
}) {
  const [target, setTarget] = useState(hit.anchor)
  if (!target || snapshot.is_demo) return null
  const literal = snapshot.cold_start?.error_literals.find(
    (e) => e.message === hit.snippet || e.message === hit.anchor?.text,
  )
  const prompt = `请先确认当前仓库是 ${snapshot.project_dir}。从 ${location(target.path, target.line)} 的「${hit.snippet}」开始，只读追踪触发条件、跨模块调用、正常产出和异常原文。\n用 map_entry_flow 梳理此入口，再用 upsert_nodes 增量写入 view_mode: tree 的行为地图，使用稳定节点 ID、flow/branch/merge 边与条件标签，每个节点提供经核实的 CodeAnchor 数组 anchors（path、symbol 或 text），异常分支用 error_cases.anchor_id 关联原文。执行 check_drift 核对；未证实关系注明缺口，不修改业务源码。无 MCP 则返回同结构 JSON 供审核。`
  return (
    <>
      <div className="inspector-heading">
        <small>扫描发现 · {literal ? '报错原文' : '业务入口'}</small>
        <h2>{hit.snippet}</h2>
      </div>
      <section>
        {literal?.occurrences.map((o) => (
          <button
            className="anchor"
            key={location(o.path, o.line)}
            onClick={() => setTarget({ ...o, text: literal.message })}
          >
            {location(o.path, o.line)}
          </button>
        ))}
        <CodePreview
          projectRequest={projectRequest}
          key={location(target.path, target.line)}
          target={target}
          explicitLine={target.line}
          onLine={(line) => setTarget({ ...target, line })}
        />
      </section>
      <section>
        <CopyButton label="复制 AI 梳理此入口指令" text={prompt} />
      </section>
    </>
  )
}
