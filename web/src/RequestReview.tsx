import { useEffect, useState } from 'react'
import type { AiRequest, FileDiffResponse } from './pipeline'
import type { BoardActions } from './useBoards'
import { Button, Badge } from './ui'
type Read = BoardActions['projectRequest']
export function validCommit(value?: string | null) {
  return value && /^[0-9a-f]{4,64}$/i.test(value) ? value : undefined
}

// Diff selection is independent of the source location used for a new instruction.
export function DiffFiles({ paths, base, read }: { paths: string[]; base?: string; read: Read }) {
  const [selected, select] = useState('')
  const path = paths.includes(selected) ? selected : paths[0]
  return (
    <>
      {paths.length > 1 && (
        <select aria-label="选择改动文件" value={path} onChange={(e) => select(e.target.value)}>
          {paths.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      )}
      {paths.length === 1 && <code>{path}</code>}
      <Diff key={path} path={path} base={base} read={read} />
    </>
  )
}

function Diff({ path, base, read }: { path: string; base?: string | null; read: Read }) {
  const [diff, setDiff] = useState<FileDiffResponse>(),
    [error, fail] = useState('')
  useEffect(() => {
    const abort = new AbortController(),
      q = new URLSearchParams({ path })
    if (base) q.set('base', base)
    read<FileDiffResponse>(`/api/diff?${q}`, { signal: abort.signal })
      .then((d) => {
        if (!abort.signal.aborted) setDiff(d)
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message)
      })
    return () => abort.abort()
  }, [path, base, read])
  if (!diff) return <p>{error || '正在读取改动…'}</p>
  if (!diff.has_changes)
    return (
      <p>
        {diff.base_commit
          ? `对比 ${diff.base_commit.slice(0, 8)}，当前文件没有差异。`
          : '当前文件没有可显示的差异。'}
      </p>
    )
  return (
    <div className="diff">
      <small>
        对比 {diff.base_commit?.slice(0, 8) || 'HEAD'}　+{diff.stats.additions}　−{diff.stats.deletions}
      </small>
      <pre tabIndex={0}>
        {diff.diff.split('\n').map((line, i) => (
          <span
            key={i}
            className={
              line.startsWith('+')
                ? 'add'
                : line.startsWith('-')
                  ? 'del'
                  : line.startsWith('@@')
                    ? 'hunk'
                    : ''
            }
          >
            {line}
            {'\n'}
          </span>
        ))}
      </pre>
      {diff.truncated && <small>仅显示部分差异</small>}
    </div>
  )
}
export function RequestReview({ request: r }: { request: AiRequest }) {
  const state = {
    open: '等待领取',
    claimed: `${r.claimed_by || 'AI'} 已领取`,
    review: '待确认',
    done: '已通过',
  }[r.state]
  return (
    <section className="request">
      <div className="row wrap">
        <strong>{r.id}</strong>
        <Badge tone={r.state === 'review' ? 'review' : 'neutral'}>{state}</Badge>
        <small>
          {r.scope_label} · v{r.revision}
        </small>
      </div>
      {r.result_summary && <p>{r.result_summary}</p>}
      <details>
        <summary>查看要求</summary>
        <p>{r.target_message}</p>
        {r.instruction}
      </details>
    </section>
  )
}
export function ReviewActions({ request, actions }: { request: AiRequest; actions: BoardActions }) {
  const [reopen, setReopen] = useState(false),
    [extra, write] = useState(''),
    [busy, pending] = useState(false),
    [error, fail] = useState('')
  async function save(state: 'open' | 'done') {
    pending(true)
    fail('')
    try {
      const instruction =
        state === 'open' && extra.trim() ? `${request.instruction}\n补充：${extra.trim()}` : undefined
      await actions.saveRequest({ state, instruction }, request)
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      pending(false)
    }
  }
  return (
    <div className="drawer-actions">
      {reopen && (
        <textarea
          autoFocus
          aria-label="补充意见"
          placeholder="退回时补充要求（选填）"
          value={extra}
          onChange={(e) => write(e.target.value)}
        />
      )}
      <div className="row">
        <Button intent="primary" size="md" disabled={busy} onClick={() => save(reopen ? 'open' : 'done')}>
          {reopen ? '确认退回' : '确认通过'}
        </Button>
        <Button size="md" disabled={busy} onClick={() => setReopen(!reopen)}>
          {reopen ? '取消' : '还要再改'}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
