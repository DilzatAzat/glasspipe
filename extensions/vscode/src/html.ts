import { randomBytes } from 'node:crypto'

/**
 * Builds the sidebar document from the bundled web/dist index.html (docs/CONTRACT.md §7.4.2).
 * Root-relative asset URLs become webview URIs; scripts run only with a per-load nonce;
 * the page cannot open any network connection of its own.
 */

export interface PageOptions {
  /** `webview.cspSource`. */
  cspSource: string
  /** Maps a path relative to media/web (e.g. `assets/index.js`) to a webview URI string. */
  asset: (relative: string) => string
  nonce?: string
}

export const createNonce = () => randomBytes(18).toString('base64').replace(/[+/=]/g, '')

const escapeAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function contentSecurityPolicy(cspSource: string, nonce: string) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    // React and XYFlow set inline styles (same allowance as the daemon CSP).
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** Only bundled files: no scheme, no traversal, no hidden files, no source maps. */
function safeAsset(path: string) {
  const rel = path.replace(/^\//, '')
  if (!rel || /^[a-z][a-z0-9+.-]*:/i.test(rel) || rel.startsWith('/')) return undefined
  const parts = rel.split(/[?#]/)[0].split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.'))) return undefined
  if (/\.map$/i.test(parts.at(-1)!)) return undefined
  return parts.join('/')
}

export function renderPage(indexHtml: string, opts: PageOptions) {
  const nonce = opts.nonce ?? createNonce()
  if (!/^[A-Za-z0-9]+$/.test(nonce)) throw new Error('invalid nonce')
  const rewrite = (value: string) => {
    if (!value.startsWith('/') || value.startsWith('//')) return value
    const rel = safeAsset(value)
    return rel ? opts.asset(rel) : ''
  }
  let html = indexHtml
    // Drop any CSP shipped with the page; the host owns the policy.
    .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
    .replace(/\s(src|href)="([^"]*)"/g, (_m, attr: string, value: string) => ` ${attr}="${escapeAttr(rewrite(value))}"`)
    // Every script carries the nonce; anything else would be blocked by the CSP anyway.
    .replace(/<script\b(?![^>]*\snonce=)/gi, `<script nonce="${nonce}"`)
  const host = JSON.stringify({ mode: 'vscode', logo: opts.asset('pipeline.svg') }).replace(/</g, '\\u003c')
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(contentSecurityPolicy(opts.cspSource, nonce))}">`,
    `<script nonce="${nonce}">window.__GLASSPIPE_HOST__=${host}</script>`,
  ].join('\n    ')
  // Host marker must run before the module bundle.
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n    ${head}`) : `${head}\n${html}`
  return html
}

/** Fallback page when media/web is missing (e.g. a source checkout without `npm run build:vscode`). */
export function missingPage(cspSource: string) {
  const nonce = createNonce()
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttr(
    contentSecurityPolicy(cspSource, nonce),
  )}"></head><body><p>项目地图资源缺失，请重新安装 Glasspipe 扩展。</p></body></html>`
}
