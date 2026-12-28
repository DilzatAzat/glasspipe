import { createContext, useContext, useEffect, useState } from 'react'
import { defaultTransport, type Transport } from './transport'

// One transport per page. Components without `actions` read host capabilities here.
export const HostContext = createContext<Transport>(defaultTransport)
export const useHost = () => useContext(HostContext)

/**
 * Origin for copyable HTTP/MCP snippets. In the IDE this is the daemon's verified loopback
 * origin from the host, never the webview's own `vscode-webview://` origin.
 */
export function useApiOrigin(override?: Transport) {
  // Always call useHost first so the hook order never depends on whether an override is passed.
  const context = useHost()
  const transport = override ?? context
  const [origin, setOrigin] = useState(() => transport.apiOrigin())
  useEffect(() => {
    setOrigin(transport.apiOrigin())
    return transport.subscribeHostState?.(() => setOrigin(transport.apiOrigin()))
  }, [transport])
  return origin
}

// Webviews cannot load root-relative URLs, so the extension passes the icon URI in.
export const brandIcon = () => {
  const logo = window.__GLASSPIPE_HOST__?.logo
  return typeof logo === 'string' && logo ? logo : '/pipeline.svg'
}
