import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { NodeInspector, type InspectorProps } from './NodeInspector'

export function NodeDrawer({ close, inspector }: { close: () => void; inspector?: InspectorProps }) {
  const node = inspector?.node
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!node) return
    const previous = document.activeElement
    panel.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (previous instanceof HTMLElement && document.activeElement === panel.current) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [node?.id, close])

  return (
    <aside className="drawer absolute inset-y-0 right-0 flex flex-col bg-white" tabIndex={-1}
      aria-label="节点详情" inert={!node} ref={panel}>
      <div className="drawer-heading flex items-center justify-between">
        节点详情
        <button className="icon-button" onClick={close} aria-label="关闭详情"><X size={18} /></button>
      </div>
      {inspector && <NodeInspector {...inspector} key={inspector.node.id} />}
    </aside>
  )
}
