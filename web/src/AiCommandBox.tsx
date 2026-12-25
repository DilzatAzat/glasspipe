import { useState } from 'react'
import { MessageSquareText, Plus, Trash2 } from 'lucide-react'
import { CopyButton, sourcePaths } from './CodePreview'
import type { PipelineBoard, PipelineNode } from './pipeline'
import { api } from './useBoards'

export interface CommandContext {
  projectName?: string
  path: PipelineBoard[]
  node: PipelineNode
  drafts: Map<string, string>
  receiveNotes: (board: PipelineBoard, nodeId: string) => void
}

function prompt({ projectName, path, node }: CommandContext, file: string, draft: string) {
  const paths = [...new Set([...sourcePaths(node), file].filter(Boolean))]
  const notes = node.human_notes?.filter(n => !n.resolved).map(n => n.text) ?? []
  const requests = draft.trim() ? [draft.trim()] : notes
  const errors = node.error_cases?.map(e => [
    `- 条件：${e.condition}`, e.code && `  - 错误码：${e.code}`, `  - 提示原文：${e.message}`,
    e.suggestion && `  - 处理建议：${e.suggestion}`,
  ].filter(Boolean).join('\n'))
  return [
    `# 改造 ${projectName || path[0].title} / ${node.title}`,
    `- 架构路径：${[...path.map(b => b.title), node.title].join(' › ')}`,
    `- 节点：${path.at(-1)!.board_id}:${node.id}`,
    `- 源码定位：${paths.map(p => '`' + p + '`').join('、') || '请先确认模块路径'}`,
    '', '## 改造要求', ...(requests.length ? requests.map((text, i) => `${i + 1}. ${text}`) : ['请先分析现状并提出方案，等待确认后修改。']),
    '', '## 当前行为', `- 职责：${node.spec.responsibility || '未说明'}`,
    `- 触发：${node.trigger || '未说明'}`, `- 产出：${node.outcome || '未说明'}`,
    `- 输入：${node.spec.inputs?.join('、') || '未说明'}`, `- 输出：${node.spec.outputs?.join('、') || '未说明'}`,
    '', '## 报错分支', ...(errors?.length ? errors : ['暂无记录']),
    '', '## 验收', '请先核对实际源码，只修改与上述要求相关的逻辑，保持未涉及的接口兼容。覆盖正常与异常分支，列出改动文件、验证结果与剩余风险。',
  ].join('\n')
}

export function AiCommandBox(props: CommandContext & { file: string }) {
  const { node, path, file, receiveNotes, projectName, drafts } = props
  const boardId = path.at(-1)!.board_id
  const draftKey = JSON.stringify([projectName, boardId, node.id])
  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState<{ id: string; resolved: boolean }>()

  // Keep unsent instructions local when comparing nodes or switching views.
  function updateDraft(text: string) {
    if (text) drafts.set(draftKey, text)
    else drafts.delete(draftKey)
    setDraft(text)
  }

  async function save(method: 'POST' | 'PATCH' | 'DELETE', id?: string, resolved?: boolean) {
    const endpoint = `${api}/api/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(node.id)}/notes`
    if (id && resolved !== undefined) setPending({ id, resolved })
    setSaving(true)
    setError('')
    try {
      const response = await fetch(id ? `${endpoint}/${encodeURIComponent(id)}` : endpoint, {
        method, headers: { 'Content-Type': 'application/json' },
        body: method === 'DELETE' ? undefined : JSON.stringify(method === 'POST' ? { text: draft.trim() } : { resolved }),
      })
      if (!response.ok) throw new Error(String(response.status))
      const result: { board: PipelineBoard } = await response.json()
      receiveNotes(result.board, node.id)
      if (method === 'POST' && drafts.get(draftKey) === draft) updateDraft('')
    } catch {
      setError('批注未保存，请检查连接后重试。')
    } finally {
      setPending(undefined)
      setSaving(false)
    }
  }
  return (
    <section className="command" aria-label="指挥 AI 改造">
      <h3><MessageSquareText size={17} />指挥 AI 改造</h3>
      {node.human_notes?.map(note => (
        <div className="note" key={note.id}>
          <label><input type="checkbox" disabled={saving} checked={pending?.id === note.id ? pending.resolved : !!note.resolved}
            onChange={e => save('PATCH', note.id, e.target.checked)} /><span>{note.text}</span></label>
          <button className="icon-button" disabled={saving} title="删除批注" onClick={() => save('DELETE', note.id)}><Trash2 size={15} /></button>
        </div>
      ))}
      <form onSubmit={e => { e.preventDefault(); if (draft.trim()) void save('POST') }}>
        <textarea aria-label="优化批注" rows={3} placeholder="希望这个节点如何改进？" value={draft} disabled={saving} onChange={e => updateDraft(e.target.value)} />
        <button disabled={saving || !draft.trim()}><Plus size={14} />添加批注</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <p className="command-hint">{draft.trim() ? '指令将使用当前输入。' : '指令将包含所有未解决批注。'}仅复制，不会自动执行。</p>
      <CopyButton label="复制精准 AI 改造指令" text={prompt(props, file, draft)} />
    </section>
  )
}
