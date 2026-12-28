import { createContext, useContext } from 'react'
import { defaultTransport, type Transport } from './transport'

// One transport per page. Components without `actions` read host capabilities here.
export const HostContext = createContext<Transport>(defaultTransport)
export const useHost = () => useContext(HostContext)

// Webviews cannot load root-relative URLs, so the extension passes the icon URI in.
export const brandIcon = () => {
  const logo = window.__GLASSPIPE_HOST__?.logo
  return typeof logo === 'string' && logo ? logo : '/pipeline.svg'
}
