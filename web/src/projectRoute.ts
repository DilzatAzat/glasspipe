export type ProjectRoute =
  { kind: 'empty' } | { kind: 'valid'; projectId: string } | { kind: 'invalid'; reason: string }

export function parseProjectRoute(search: string): ProjectRoute {
  const ids = new URLSearchParams(search).getAll('project')
  if (!ids.length) return { kind: 'empty' }
  if (ids.length > 1) return { kind: 'invalid', reason: '链接里有多个项目，请选择一个项目。' }
  if (!ids[0].trim()) return { kind: 'invalid', reason: '项目编号为空，请选择项目或补全链接。' }
  return { kind: 'valid', projectId: ids[0] }
}

export const projectHref = (id: string) => `/?project=${encodeURIComponent(id)}`

// History writes don't emit popstate. Notify only listeners in this document.
const routeChange = 'glasspipe:route'
export function pushProjectUrl(id: string) {
  window.history.pushState(null, '', projectHref(id))
  window.dispatchEvent(new Event(routeChange))
}
export function replaceProjectUrl(id: string) {
  window.history.replaceState(null, '', projectHref(id))
  window.dispatchEvent(new Event(routeChange))
}
export function subscribeProjectRoute(cb: () => void) {
  window.addEventListener('popstate', cb)
  window.addEventListener(routeChange, cb)
  return () => {
    window.removeEventListener('popstate', cb)
    window.removeEventListener(routeChange, cb)
  }
}
