import { ChevronDown, ChevronRight, Layers, ScanSearch } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PipelineBoard } from './pipeline'
import type { Hierarchy, Navigate } from './hierarchy'
import { kinds, Signals } from './NodeCard'

interface Props {
  graph: Hierarchy
  path: PipelineBoard[]
  selected?: string
  navigate: Navigate
  discover: () => void
}

export function OutlineSidebar({ graph, path, selected, navigate, discover }: Props) {
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const active = path.at(-1)
  const currentId = active?.board_id
  useEffect(() => {
    // Re-open hidden ancestors after a search or a link from another board.
    setFolds({})
  }, [currentId])
  function branch(b: PipelineBoard, ancestors: PipelineBoard[], id: string) {
    const depth = ancestors.length
    const expand = folds[id] ?? (!depth || path.includes(b))
    const CurrentIcon = expand ? ChevronDown : ChevronRight
    const toggle = () => setFolds((prev) => ({ ...prev, [id]: !expand }))
    return (
      <div key={id} className={depth ? 'nested' : 'root-board'}>
        <div className="tree-row" data-selected={active === b && !selected}>
          <button aria-label={expand ? '收起分组' : '展开分组'} onClick={toggle}>
            <CurrentIcon size={14} />
          </button>
          <button
            title={b.title}
            onClick={() => {
              setFolds((prev) => ({ ...prev, [id]: true }))
              navigate(b.board_id)
            }}
          >
            {!depth && <Layers size={14} />}
            <strong>{b.title}</strong>
            <Signals items={graph.signals.get(b)} compact />
          </button>
        </div>
        {expand &&
          b.nodes.map((node) => {
            const child = graph.children.get(node)
            const nested = child && !ancestors.includes(child) && child !== b
            const childId = `${id}/${node.id}`
            const Icon = kinds[node.kind ?? 'module'].icon
            return (
              <div key={node.id}>
                <button
                  className="tree-item"
                  title={node.title}
                  data-kind={node.kind ?? 'module'}
                  data-selected={active === b && selected === node.id}
                  onClick={() => navigate(b.board_id, node.id)}
                >
                  <Icon size={14} />
                  <span>{node.title}</span>
                  <Signals items={graph.signals.get(node)} compact />
                </button>
                {nested && branch(child, [...ancestors, b], childId)}
              </div>
            )
          })}
      </div>
    )
  }
  return (
    <aside className="project-outline" aria-label="项目大纲">
      <h2>项目大纲</h2>
      {graph.roots.map((root) => branch(root, [], root.board_id))}
      {!graph.snapshot.is_demo && (
        <button className="tree-item discover-nav" data-selected={!active} onClick={discover}>
          <ScanSearch size={16} />
          扫描发现
        </button>
      )}
    </aside>
  )
}
