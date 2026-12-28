// P2-2: a long project name in the 310px IDE sidebar must not overlap the header buttons.
// Renders the production web bundle (media/web) under the IDE host marker in real Chromium.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const media = fileURLToPath(new URL('../media/web/', import.meta.url))
const { renderPage } = require('../test-dist/html.cjs')

/** Chromium from PLAYWRIGHT_CHROMIUM, playwright-core's own build, or any installed Playwright build. */
function browserPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM
  const own = chromium.executablePath()
  if (existsSync(own)) return own
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  const builds = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : []
  for (const d of builds)
    for (const rel of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-linux64/chrome',
      'chrome-linux/chrome',
      'chrome-win64/chrome.exe',
      'chrome-win/chrome.exe',
    ]) {
      const p = join(cache, d, rel)
      if (existsSync(p)) return p
    }
  throw new Error('No Chromium found: run `npx playwright-core install chromium` or set PLAYWRIGHT_CHROMIUM')
}

const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html' }
const LONG = 'glasspipe-v13-vscode-long-project-name-that-keeps-going'

test('310px sidebar: long project name ellipsizes and never overlaps header controls', async (t) => {
  // Host shim relays acquireVsCodeApi messages and answers like the extension would.
  const shim = `<script nonce="TESTNONCE">
    window.acquireVsCodeApi = () => ({ postMessage(m) {
      const send = (data) => setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data })))
      if (m.type === 'ready') send({ type: 'state', generation: 1, status: 'ready', project_id: 'p', project_name: ${JSON.stringify(LONG)}, folder_name: 'p' })
      const snap = { project_id: 'p', project_name: ${JSON.stringify(LONG)}, boards: {}, requests: [], runs: [], instance_id: 'i', stream_id: 's', seq: 0, mcp_connected: false, mcp_clients: [] }
      if (m.type === 'read') send({ type: 'reply', id: m.id, generation: 1, project_id: 'p', ok: true, data: snap })
      if (m.type === 'subscribe') send({ type: 'event', generation: 1, project_id: 'p', event: { type: 'snapshot', ...snap } })
    } })
  </script>`
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      const html = renderPage(readFileSync(join(media, 'index.html'), 'utf8'), {
        // CSP host sources without a port only match the default port.
        cspSource: `http://${req.headers.host}`,
        asset: (rel) => `/m/${rel}`,
        nonce: 'TESTNONCE',
      }).replace('<head>', `<head>${shim}`)
      res.writeHead(200, { 'Content-Type': 'text/html' })
      return res.end(html)
    }
    const file = join(media, decodeURIComponent(req.url.replace(/^\/m\//, '')))
    if (!req.url.startsWith('/m/') || !file.startsWith(media) || !existsSync(file)) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: browserPath() })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 310, height: 700 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes("'frame-ancestors' is ignored")) errors.push(m.text())
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const name = page.locator('header .project strong')
  await name.waitFor({ timeout: 10000 })
  assert.equal(await name.textContent(), LONG)
  const box = (l) => l.boundingBox()
  // Styles applied (guards against the stylesheet being blocked by the CSP).
  assert.equal(await page.locator('header').evaluate((el) => getComputedStyle(el).display), 'flex')
  const nameBox = await box(name)
  const header = await box(page.locator('header'))
  const controls = page.locator('header .search, header .right > button')
  const count = await controls.count()
  assert.ok(count >= 3, `header controls: ${count}`)
  for (let i = 0; i < count; i++) {
    const c = await box(controls.nth(i))
    if (!c || c.width === 0) continue
    const label = await controls.nth(i).getAttribute('aria-label')
    assert.ok(nameBox.x + nameBox.width <= c.x + 0.5, `name (${nameBox.x}–${nameBox.x + nameBox.width}) overlaps ${label} (${c.x}–${c.x + c.width})`)
    assert.ok(c.x + c.width <= header.x + header.width + 0.5, `${label} overflows the header`)
  }
  const clipped = await name.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, overflow: getComputedStyle(el).textOverflow }))
  assert.equal(clipped.overflow, 'ellipsis')
  assert.ok(clipped.scroll > clipped.client, 'long name is truncated')
  assert.ok(await page.getByRole('button', { name: '在浏览器打开' }).first().isVisible())
  assert.deepEqual(errors, [])
})
