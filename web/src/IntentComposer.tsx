import { useState } from 'react'
import type { SnapshotPayload, PipelineBoard, PipelineNode } from './pipeline'
import type { BoardActions } from './useBoards'
import { location, type Target, type Evidence } from './anchors'
import { Button } from './ui'
export function IntentComposer({
  snapshot: s,
  projectContext,
  board,
  node,
  index,
  scope,
  plan,
  file,
  evidence,
  drafts,
  actions,
  cancel,
}: {
  snapshot: SnapshotPayload
  projectContext: string
  board: PipelineBoard
  node: PipelineNode
  index: number | null
  scope: string
  plan: boolean
  file?: Target
  evidence?: Evidence
  drafts: Map<string, string>
  actions: BoardActions
  cancel: () => void
}) {
  const cases = node.error_cases ?? [],
    single = index == null ? undefined : cases[index]
  const draftKey = JSON.stringify([board.board_id, node.id, index, single?.message, plan])
  const [text, write] = useState(drafts.get(draftKey) || ''),
    [busy, pending] = useState(false),
    [notice, tell] = useState('')
  const connected = s.mcp_connected && actions.connection === 'connected'
  const canSend = !!text.trim() && !busy
  function update(value: string) {
    write(value)
    drafts.set(draftKey, value)
    tell('')
  }
  async function run(task: () => Promise<string>) {
    pending(true)
    tell('')
    try {
      tell(await task())
    } catch (e) {
      tell(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      pending(false)
    }
  }
  function mark() {
    return run(async () => {
      const r = await actions.saveRequest({
        board_id: board.board_id,
        node_id: node.id,
        error_case_index: index ?? null,
        target_message: single?.message ?? null,
        scope_label: scope,
        instruction: text.trim(),
      })
      if (drafts.get(draftKey) === text) update('')
      return `${r.id} 已排队 · 对 AI 说「处理我在地图标的 ${r.id}」`
    })
  }
  function copy() {
    return run(async () => {
      const instruction = [
        projectContext,
        `${s.project_name} › ${board.title} › ${node.title}`,
        scope,
        single
          ? `原文：${single.message}；条件：${single.condition}。不要改变其他分支。`
          : cases.map((c) => c.message).join('\n'),
        plan
          ? `蓝图：${node.trigger || ''} → ${node.outcome || node.spec?.responsibility || ''}`
          : file
            ? `参考：${location(file.path, evidence ? evidence.line : file.focus_line)}`
            : '',
        evidence?.notFound ? '未找到原文，请先查明位置，不要猜测。' : '',
        text.trim(),
        '请验证并说明影响范围。',
      ]
        .filter(Boolean)
        .join('\n')
      await navigator.clipboard.writeText(instruction)
      return '已复制，请粘贴到 AI 对话'
    })
  }
  return (
    <section className="intent drawer-actions">
      <div className="row">
        <h3>{plan ? '让 AI 实现这里' : '想改哪里？'}</h3>
        <button onClick={cancel}>收起</button>
      </div>
      <textarea
        autoFocus
        aria-label="修改要求"
        maxLength={4000}
        value={text}
        placeholder={plan ? '说明要实现的行为和验收条件…' : '说明期望的变化和验收条件…'}
        onChange={(e) => update(e.target.value)}
      />
      <div className="row">
        <Button size="md" intent="primary" disabled={!canSend} onClick={connected ? mark : copy}>
          {connected ? '标记给 AI' : '复制修改要求给 AI'}
        </Button>
        <Button size="md" disabled={!canSend} onClick={connected ? copy : mark}>
          {connected ? '复制要求' : '标记进队列'}
        </Button>
      </div>
      <small role="status">
        {notice || (connected ? '标记仅加入队列，请让 AI 领取。' : '复制后粘贴到 AI 对话，不会自动执行。')}
      </small>
    </section>
  )
}
