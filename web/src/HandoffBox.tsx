import { useState } from 'react'
import { BookmarkPlus, Send } from 'lucide-react'
import { CopyButton } from './CodePreview'
import type { PipelineBoard, PipelineNode, SnapshotPayload } from './pipeline'
import { invalid, location, occurrences, type Evidence, type Target } from './anchors'
import type { BoardActions } from './useBoards'

interface Props {
  drafts: Map<string, string>
  scopeChanged: boolean
  node: PipelineNode
  snapshot: SnapshotPayload
  path: PipelineBoard[]
  anchors: Target[]
  scope: number
  select: (scope: number) => void
  evidence?: Evidence
  saveNote: BoardActions['saveNote']
}
export function HandoffBox({
  drafts,
  scopeChanged,
  node,
  snapshot,
  path,
  anchors,
  scope,
  select,
  evidence,
  saveNote,
}: Props) {
  const board = path.at(-1)!.board_id
  const draftKey = JSON.stringify([board, node.id])
  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? '')
  const [checked, setChecked] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  if (snapshot.is_demo)
    return <p className="notice neutral">当前为独立只读示例，切至本地真实项目后可生成交接任务包。</p>
  const notes = node.human_notes?.filter((n) => !n.resolved) ?? []
  const cases = node.error_cases ?? []
  const specific = cases[scope]
  // A branch handoff must not collect anchors from sibling errors, even if
  // the user browsed them before copying the task.
  const related = !specific
    ? anchors
    : anchors.filter((a) =>
        specific.anchor_id
          ? a.anchor_id === specific.anchor_id
          : a.text === specific.message || (!a.text && (!evidence || evidence.path === a.path)),
      )
  const selected =
    evidence && (specific?.anchor_id ? related.some((a) => a.path === evidence.path) : true) ? evidence : undefined
  const repair =
    !snapshot.project_dir ||
    (!!specific && selected?.notFound) ||
    anchors.every(invalid) ||
    (specific?.anchor_id ? related.every(invalid) : !selected && related.every(invalid))
  const requests = [
    ...new Set([draft.trim(), ...notes.filter((n) => checked.includes(n.id)).map((n) => n.text)].filter(Boolean)),
  ]
  // Branch references come from the current literal lookup, never a cached symbol line.
  const references = new Set<string>()
  if (selected) {
    references.add(
      specific && !selected.line ? `${selected.path}（原文待核实）` : location(selected.path, selected.line),
    )
  }
  const warnings = new Set<string>()
  if (selected?.warning) warnings.add(selected.warning)
  for (const a of related) {
    if (!specific) {
      const warning = occurrences(a).warning
      if (warning) warnings.add(warning)
    }
    if (invalid(a)) continue
    if (specific) {
      if (!selected) references.add(`${a.path}（原文待核实）`)
    } else {
      const link = location(a.path, a.focus_line)
      references.add(`${link}${a.symbol ? ` (${a.symbol})` : ''}${!a.exists || a.unverified ? '（待核实）' : ''}`)
    }
  }
  const packet = [
    `# ${repair ? '修复源码定位' : '改造'}：${node.title}`,
    `项目：${snapshot.project_name} · ${snapshot.project_dir || '请先确认项目根'}${snapshot.head_commit ? ` @ ${snapshot.head_commit.slice(0, 10)}` : ''}`,
    `路径：${[...path.map((b) => b.title), node.title].join(' › ')} [${board}:${node.id}]`,
    `范围：${specific ? `仅此异常分支：${specific.condition}` : '当前节点整体'}`,
    node.spec?.responsibility && `职责：${node.spec.responsibility}`,
    node.trigger && `触发：${node.trigger}`,
    node.outcome && `预期：${node.outcome}`,
    ...(specific ? [specific] : cases).map((e) => `- ${e.condition} → ${e.code ?? ''} ${e.message}`),
    specific && selected?.notFound && '未在当前文件中找到该报错原文',
    repair
      ? `原定位失效或未核实：${related.map((a) => a.path).join('、') || '没有有效锚点'}`
      : `源码：${[...references].join('、')}`,
    warnings.size && `注意：${[...warnings].join('；')}。先检查共享引用，不要误改其他分支。`,
    ...requests.map((text) => `- 要求：${text}`),
    repair
      ? '仅排查目录、文件、符号和原文，给出可验证的替代锚点与行号，不修改业务代码。'
      : '先核对仓库与源码，只修改所选范围。验收：验证目标触发与预期产出；回归正常路径及非目标异常，确保不变。返回差异和测试结果。',
  ]
    .filter(Boolean)
    .join('\n')
  async function save() {
    setSaving(true)
    try {
      await saveNote(board, node.id, draft.trim())
      setStatus('已存为备忘，本次范围不变')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '备忘保存失败')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="handoff">
      <h3>
        <Send size={15} />
        交给 AI
      </h3>
      {scopeChanged && (
        <div className="notice">
          所选报错已变化，请重新选择范围。
          <button className="link" onClick={() => select(-1)}>
            改为当前节点整体
          </button>
        </div>
      )}
      {!!cases.length && (
        <select
          aria-label="交接范围"
          value={specific ? scope : -1}
          onChange={(e) => select(Number(e.target.value))}
        >
          <option value={-1}>当前节点整体</option>
          {cases.map((e, i) => (
            <option key={i} value={i}>
              {e.code} {e.condition}
            </option>
          ))}
        </select>
      )}
      <textarea
        rows={3}
        maxLength={2000}
        placeholder="你希望改动什么？"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          drafts.set(draftKey, e.target.value)
          setStatus('')
        }}
      />
      {!!notes.length && <p className="meta">附带备忘（仅包含勾选项）</p>}
      {notes.map((n) => (
        <label key={n.id}>
          <input
            type="checkbox"
            checked={checked.includes(n.id)}
            onChange={(e) =>
              setChecked(e.target.checked ? [...checked, n.id] : checked.filter((id) => id !== n.id))
            }
          />
          {n.text}
        </label>
      ))}
      <details>
        <summary>预览本次任务包</summary>
        <pre>{packet}</pre>
      </details>
      <div className="row wrap">
        <CopyButton
          label={repair ? '复制定位修复排查指令' : '复制本次任务包'}
          text={packet}
          disabled={scopeChanged || (!repair && !requests.length)}
        />
        <button className="btn" disabled={!draft.trim() || saving} onClick={save}>
          <BookmarkPlus size={15} />
          存为备忘
        </button>
      </div>
      {status && <small role="status">{status}</small>}
    </section>
  )
}
