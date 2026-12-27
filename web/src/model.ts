import type {
  PipelineBoard as Board,
  PipelineEdge as Edge,
  PipelineNode as Step,
  SnapshotPayload,
} from './pipeline'

// Compact legacy prose only for display. IDs, conditions and exact error text stay intact.
const names: [RegExp, string, string?][] = [
  [/^首页 · 探索广场$/, '首页'],
  [/^飞书长连接与群聊准入/, '飞书入口', '长连接与群聊'],
  [/^四路多模态输入/, '输入分流', '四类消息'],
  [/^互动卡片 2.0 回调/, '互动卡片', '按钮回调'],
  [/^Phase 1 · 公网 E2E/, '公网测试', 'E2E 与异构复核'],
  [/^Phase 2 · 零 LLM/, '线上回归', '确定性回归'],
  [/^6 项质检门禁 →/, '质检与归档', '知识库与总台账'],
  [/^parseFeishuInboundMessage.*四路分流/, '收到飞书消息'],
  [/^前端展示层（React 19 SPA）$/, '网页端'],
  [/^API 网关与安全基线$/, 'API 网关', '安全路由'],
  [/^核心业务层（Skill /, '业务服务', '校验与处理'],
  [/^阿里云 OSS/, '对象存储', '阿里云 OSS'],
  [/^PostgreSQL \d+ \(\d+ 表\)$/, '数据库', 'PostgreSQL'],
  [/^K8s 部署/, '部署环境', 'Kubernetes'],
  [/公开链接解析与安全白名单/, '检查链接'],
  [/修改链接后的陈旧预览/, '原预览失效'],
  [/^预览成功 →/, '显示预览'],
  [/^报错.*私有库或路径不存在/, '找不到仓库或路径'],
  [/^报错.*链接格式或超/, '链接不合法'],
  [/^报错.*整仓 >/, '内容超过限制'],
  [/^报错.*符号链接.*加密/, '文件结构不符合要求'],
  [/^报错.*超时.*限流/, '暂时无法读取'],
  [/^普通群聊消息.*静默/, '静默忽略'],
]
export function title(n: Step) {
  return (
    n.short_title ||
    names.find(([re]) => re.test(n.title))?.[1] ||
    n.title
      .replace(/^(报错|Tab \d+|通道 [A-Z])\s*·\s*/, '')
      .replace(/^点击「\+?\s*(.+)」按钮$/, '$1')
      .replace(/\s*[（(]\d{3}[）)]$/, '')
  )
}
export function subtitle(n: Step) {
  return (
    names.find(([re]) => re.test(n.title))?.[2] ||
    (n.spec?.responsibility || n.outcome || n.trigger || n.detail?.summary || n.layer || n.title).split(
      /[，、；。]/,
    )[0]
  )
}
export function journeySubtitle(n: Step) {
  for (const field of [n.spec?.responsibility, n.outcome, n.trigger, n.detail?.summary]) {
    const first = field
      ?.trim()
      .split(/[。；！？;\n]|\.\s/)[0]
      .trim()
    if (!first || first === title(n)) continue
    // Keep a short complete clause, rather than wrapping long descriptions over the next row.
    const clause = first.split(/[，,]/)[0]
    return first.length > 18 && clause.length >= 7 ? clause : first
  }
  return ''
}

export function effectLabel(n: Step) {
  switch (n.state_effect) {
    case 'return':
      return `↺ 回到${n.return_target?.trim() || '首页'}`
    case 'inline':
      return '⟳ 原地生效'
    case 'silent':
      return '静默忽略'
  }
}
export function planned(s: SnapshotPayload, b: Board, n: Step) {
  return n.planned || s.node_freshness[`${b.board_id}:${n.id}`]?.state === 'planned'
}
export const side = (e: Edge) =>
  e.kind === 'guard' || /^(改链接|预览后修改链接|普通群聊)$/.test(e.label || '')
export const dashed = (e: Edge) => side(e) || e.kind === 'deploy' || /部署|K8s 发布/.test(e.label || '')
export function label(e: Edge) {
  const text = e.label || ''
  const verbs: Record<string, string> = {
    'HTTPS + Cookie': '发请求',
    'REST /api/v1': '转交',
    'Zip / Outbox': '存文件',
    行锁事务: '读写记录',
    'K8s 发布': '发布部署',
    改链接: '预览后修改链接',
    '私有/404': '私有或不存在',
    格式错: '格式错误',
    '发确认/分流卡': '发送卡片',
    人工确认归档: '确认归档',
    '超时/限流': '超时或限流',
  }
  return Object.hasOwn(verbs, text) ? verbs[text] : text
}

// A spanning forest determines the initial path, never the number of rendered edges.
export function topology(board: Board) {
  const nodes = new Map(board.nodes.map((n) => [n.id, n]))
  const edges = board.edges.filter((e) => nodes.has(e.source) && nodes.has(e.target))
  const outs = new Map<string, Edge[]>()
  const targets = new Set<string>()
  for (const e of edges) {
    if (!outs.has(e.source)) outs.set(e.source, [])
    outs.get(e.source)!.push(e)
    targets.add(e.target)
  }
  const next = (id: string) => outs.get(id) ?? []
  const roots = board.nodes.filter((n) => !targets.has(n.id))
  const parents = new Map<string, Edge>()
  const seen = new Set<string>()
  function visit(root: Step) {
    const queue = [root.id]
    seen.add(root.id)
    for (const id of queue)
      for (const e of next(id))
        if (!seen.has(e.target)) {
          parents.set(e.target, e)
          queue.push(e.target)
          seen.add(e.target)
        }
  }
  roots.forEach(visit)
  for (const n of board.nodes)
    if (!seen.has(n.id)) {
      roots.push(n)
      visit(n)
    }
  function path(id: string) {
    const result = [id]
    while (parents.has(id)) {
      id = parents.get(id)!.source
      result.unshift(id)
    }
    return result
  }
  const entry = roots[0]
  const choices = entry ? next(entry.id).filter((e) => !side(e)) : []
  const decision = choices.length === 1 && next(choices[0].target).length ? choices[0].target : entry?.id
  const action =
    choices.length === 1 && choices[0].label
      ? label(choices[0]).replace(/^点(?:击)?/, '')
      : entry
        ? title(entry)
        : board.title
  return { nodes, edges, next, roots, path, entry, decision, action, parents }
}
export function directCount(b: Board) {
  const t = topology(b)
  return t.roots.length === 1 ? t.next(t.entry.id).length || 1 : t.roots.length
}
