// §9.2 / §9.3: the IDE sidebar completes the whole loop without a browser.
// Production web bundle (media/web) in real Chromium → postMessage relay → real Bridge →
// loopback mock daemon. Every write goes through the host's `mutate` whitelist.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserPath } from './chromium.mjs'
import { tempDir } from './helpers.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const { Bridge } = require('../test-dist/bridge.cjs')
const { renderPage } = require('../test-dist/html.cjs')
const media = fileURLToPath(new URL('../media/web/', import.meta.url))
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html' }
const PROJECT = 'proj-ide'
const now = new Date().toISOString()

function fixture() {
  const node = {
    id: 'login',
    title: '登录校验',
    kind: 'module',
    layer: 'backend',
    updated_at: now,
    anchors: [{ id: 'a1', path: 'src/login.ts', symbol: 'login' }],
    error_cases: [{ condition: '密码不匹配', message: '账号或密码不正确', code: 'E401' }],
  }
  const review = {
    id: 'R-1',
    project_id: PROJECT,
    board_id: 'live',
    board_title: '系统架构',
    node_id: 'login',
    node_title: '登录校验',
    error_case_index: null,
    scope_label: '整个步骤',
    instruction: '补充锁定提示',
    anchors: [],
    state: 'review',
    files_changed: ['src/login.ts'],
    base_commit: 'abc1234',
    revision: 3,
    created_at: now,
    updated_at: now,
  }
  const second = {
    ...review,
    id: 'R-3',
    instruction: '统一错误提示文案',
    revision: 5,
    created_at: new Date(Date.now() - 1000).toISOString(),
  }
  const run = {
    id: 'run-1',
    project_id: PROJECT,
    source: 'api',
    harness: '回归脚本',
    title: '登录回归',
    status: 'ok',
    spans: [],
    started_at: now,
    ended_at: now,
    updated_at: now,
  }
  return {
    version: 1,
    project_id: PROJECT,
    project_name: PROJECT,
    project_dir: '/work/proj-ide',
    is_demo: false,
    instance_id: 'i',
    stream_id: 's',
    seq: 0,
    index_state: 'ready',
    mcp_connected: false,
    mcp_clients: [],
    projects: [],
    head_commit: 'def5678',
    boards: {
      live: {
        board_id: 'live',
        title: '系统架构',
        dimension: 'architecture',
        view_mode: 'architecture',
        nodes: [node],
        edges: [],
        updated_at: now,
      },
    },
    node_freshness: {},
    cold_start: null,
    live_activity: null,
    requests: [review, second],
    runs: [run],
  }
}

async function startDaemon() {
  const state = fixture()
  const log = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      const project = url.searchParams.get('project_id')
      const entry = { method: req.method, path: url.pathname, project, origin: req.headers.origin, body: body ? JSON.parse(body) : undefined }
      log.push(entry)
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (project !== PROJECT) return send(400, { error: 'project', code: 'PROJECT_REQUIRED' })
      const p = url.pathname
      if (req.method === 'GET' && p === '/api/boards') return send(200, state)
      if (req.method === 'GET' && p === '/api/file')
        return send(200, {
          project_id: PROJECT,
          kind: 'file',
          path: 'src/login.ts',
          abs_path: '/work/proj-ide/src/login.ts',
          language: 'typescript',
          line_count: 3,
          start_line: 1,
          end_line: 3,
          focus_line: 2,
          truncated: false,
          content: 'import x\nexport function login() {}\n',
          matches: [{ line: 2, preview: 'export function login() {}', match_kind: 'symbol' }],
        })
      if (req.method === 'GET' && p === '/api/diff')
        return send(200, { project_id: PROJECT, path: 'src/login.ts', base_commit: 'abc1234', has_changes: true, truncated: false, diff: '@@ -1 +1 @@\n-old\n+new\n', stats: { additions: 1, deletions: 1 } })
      if (req.method === 'POST' && p === '/api/requests') {
        const created = { ...state.requests[0], ...entry.body, id: 'R-2', state: 'open', revision: 1, files_changed: [] }
        state.requests = [created, ...state.requests]
        return send(201, { project_id: PROJECT, request: created, requests: state.requests })
      }
      const r = /^\/api\/requests\/([^/]+)$/.exec(p)
      if (req.method === 'PATCH' && r) {
        const id = decodeURIComponent(r[1])
        const prev = state.requests.find((x) => x.id === id)
        if (entry.body.expected_revision !== prev.revision)
          return send(409, { error: 'revision', code: 'REQUEST_REVISION_CONFLICT', project_id: PROJECT })
        const next = { ...prev, ...entry.body, revision: prev.revision + 1 }
        delete next.expected_revision
        state.requests = state.requests.map((x) => (x.id === id ? next : x))
        return send(200, { project_id: PROJECT, request: next, requests: state.requests })
      }
      if (req.method === 'POST' && p === '/api/projects/rescan') return send(200, { project_id: PROJECT, seq: 0 })
      const run = /^\/api\/runs\/([^/]+)$/.exec(p)
      if (req.method === 'DELETE' && run) {
        state.runs = state.runs.filter((x) => x.id !== decodeURIComponent(run[1]))
        return send(200, { project_id: PROJECT, deleted: true, runs: state.runs })
      }
      if (req.method === 'GET') return send(200, { project_id: PROJECT })
      send(404, { error: 'nope', code: 'NOT_FOUND' })
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, port: server.address().port, log, writes: () => log.filter((e) => e.method !== 'GET') }
}

// The webview page: a relay between acquireVsCodeApi and the Node-side bridge.
async function startHost(daemon, { withoutOrigin = false } = {}) {
  const clients = new Set()
  const bridge = new Bridge({
    post: (m) => {
      // An older host (or one that could not verify the port) sends no origin.
      if (withoutOrigin && m?.type === 'state') {
        m = { ...m }
        delete m.origin
      }
      for (const c of clients) c.write(`data: ${JSON.stringify(m)}\n\n`)
    },
    openSource() {},
    openInBrowser() {},
    selectFolder() {},
    refresh() {},
  })
  const shim = `<script nonce="TESTNONCE">
    const es = new EventSource('/events');
    es.onmessage = (e) => window.dispatchEvent(new MessageEvent('message', { data: JSON.parse(e.data) }));
    const queue = [];
    let open = false;
    es.onopen = () => { open = true; queue.splice(0).forEach(send) };
    function send(m) { fetch('/post', { method: 'POST', body: JSON.stringify(m) }) }
    window.acquireVsCodeApi = () => ({ postMessage: (m) => (open ? send(m) : queue.push(m)) });
  </script>`
  const server = http.createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.write(':\n\n')
      clients.add(res)
      req.on('close', () => clients.delete(res))
      if (clients.size === 1)
        bridge.bind({
          project_id: PROJECT,
          project_name: PROJECT,
          folder_name: PROJECT,
          folder: tempDir('gp-loop-'),
          port: daemon.port,
          url: `http://127.0.0.1:${daemon.port}/?project=${PROJECT}`,
        })
      return
    }
    if (req.url === '/post') {
      let b = ''
      req.on('data', (c) => (b += c))
      req.on('end', () => {
        bridge.handle(JSON.parse(b))
        res.end('ok')
      })
      return
    }
    if (req.url === '/') {
      let html = renderPage(readFileSync(join(media, 'index.html'), 'utf8'), {
        cspSource: `http://${req.headers.host}`,
        asset: (rel) => `/m/${rel}`,
        nonce: 'TESTNONCE',
      })
      // Test relay only: the real webview keeps connect-src 'none'.
      html = html.replace("connect-src 'none'", `connect-src http://${req.headers.host}`).replace('<head>', `<head>${shim}`)
      res.writeHead(200, { 'Content-Type': 'text/html' })
      return res.end(html)
    }
    const file = join(media, decodeURIComponent((req.url ?? '').replace(/^\/m\//, '')))
    if (!req.url?.startsWith('/m/') || !file.startsWith(media) || !existsSync(file)) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, bridge, url: `http://127.0.0.1:${server.address().port}/` }
}

test('IDE sidebar: request, review, rescan and run deletion all go through the host whitelist', async (t) => {
  const daemon = await startDaemon()
  const host = await startHost(daemon)
  const browser = await chromium.launch({ executablePath: browserPath() })
  t.after(async () => {
    await browser.close()
    host.bridge.dispose()
    host.server.closeAllConnections?.()
    host.server.close()
    daemon.server.close()
  })
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: host.url })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const external = []
  page.on('request', (r) => {
    if (!r.url().startsWith(host.url)) external.push(r.url())
  })
  await page.goto(host.url)
  await page.locator('header .project strong').waitFor({ timeout: 10000 })
  const origin = `http://127.0.0.1:${daemon.port}`

  // Header: rescan available, no project switcher, browser link stays optional.
  assert.equal(await page.locator('header button.project').count(), 0)
  await page.getByRole('button', { name: '更多' }).click()
  const rescan = page.getByRole('button', { name: '重新扫描代码线索' })
  assert.ok(await rescan.isVisible(), '重新扫描代码线索 visible')
  await rescan.click()
  await waitWrite(daemon, (w) => w.path === '/api/projects/rescan')
  // A successful rescan closes the menu; a failure would leave it open with the error.
  await page.waitForFunction(() => !document.querySelector('.popover.more'), null, { timeout: 5000 })

  // Drawer: 提要求 → IntentComposer → 标记给 AI creates a request.
  await page.locator('.canvas button', { hasText: '登录校验' }).first().click()
  const drawer = page.locator('.drawer')
  await drawer.waitFor()
  const ask = drawer.getByRole('button', { name: '提要求' })
  assert.ok(await ask.isVisible(), '提要求 visible')
  await ask.click()
  await drawer.getByLabel('修改要求').fill('锁定 5 次后提示稍后再试')
  // Copy first: the copied prompt must carry the real loopback origin.
  await drawer.getByRole('button', { name: /复制/ }).first().click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.ok(copied.includes(`${origin}/api/boards?project_id=${PROJECT}`), copied)
  assert.ok(!copied.includes('vscode-webview://'), 'no webview origin in copied prompt')
  await drawer.getByRole('button', { name: /标记/ }).first().click()
  const created = await waitWrite(daemon, (w) => w.method === 'POST' && w.path === '/api/requests')
  assert.equal(created.project, PROJECT)
  assert.equal(created.body.instruction, '锁定 5 次后提示稍后再试')
  assert.ok(!('project_id' in created.body))
  await drawer.getByText(/R-2 已排队/).waitFor({ timeout: 5000 })

  // Review: 审改动 → diff → 确认通过 patches with the pinned revision.
  await drawer.getByRole('button', { name: '收起' }).click()
  await drawer.getByRole('button', { name: /R-1 ·/ }).click()
  await drawer.getByRole('button', { name: '确认通过' }).waitFor({ timeout: 5000 })
  assert.ok(await drawer.getByRole('button', { name: '还要再改' }).isVisible(), '还要再改 visible')
  await drawer.locator('.diff, pre, code').filter({ hasText: '+new' }).first().waitFor({ timeout: 5000 })
  await drawer.getByRole('button', { name: '确认通过' }).click()
  const approved = await waitWrite(daemon, (w) => w.method === 'PATCH' && w.path === '/api/requests/R-1')
  assert.deepEqual(approved.body, { state: 'done', expected_revision: 3 })

  // 还要再改 → 确认退回 reopens the other review with the note appended.
  // Still in review mode: pick the other pending item from the review selector.
  await drawer.getByLabel('选择对比待办').selectOption('R-3')
  await drawer.getByRole('button', { name: '还要再改' }).click()
  await drawer.getByLabel('补充意见').fill('错误码也要显示')
  await drawer.getByRole('button', { name: '确认退回' }).click()
  const reopened = await waitWrite(daemon, (w) => w.method === 'PATCH' && w.path === '/api/requests/R-3')
  assert.deepEqual(reopened.body, {
    state: 'open',
    instruction: '统一错误提示文案\n补充：错误码也要显示',
    expected_revision: 5,
  })
  await drawer.getByRole('button', { name: '关闭详情' }).click()

  // Work records: 删除工作记录 on a non-session run.
  await page.getByRole('button', { name: /工作白盒/ }).click()
  await page.getByRole('button', { name: '删除工作记录' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  const deleted = await waitWrite(daemon, (w) => w.method === 'DELETE')
  assert.equal(deleted.path, '/api/runs/run-1')

  const writes = daemon.writes()
  assert.deepEqual(
    writes.map((w) => `${w.method} ${w.path}`),
    ['POST /api/projects/rescan', 'POST /api/requests', 'PATCH /api/requests/R-1', 'PATCH /api/requests/R-3', 'DELETE /api/runs/run-1'],
  )
  assert.ok(daemon.log.every((e) => e.project === PROJECT && e.origin === undefined), 'bound project, no Origin header')
  assert.deepEqual(external, [], 'webview made no requests of its own')
  assert.deepEqual(errors, [])
})

test('IDE sidebar: copyable Welcome / HarnessView snippets use the verified loopback origin', async (t) => {
  const daemon = await startDaemon()
  const host = await startHost(daemon)
  const browser = await chromium.launch({ executablePath: browserPath() })
  t.after(async () => {
    await browser.close()
    host.bridge.dispose()
    host.server.closeAllConnections?.()
    host.server.close()
    daemon.server.close()
  })
  // An empty map shows the Welcome page; no runs shows the HarnessView guide.
  const empty = fixture()
  empty.boards = {}
  empty.runs = []
  empty.requests = []
  daemon.server.removeAllListeners('request')
  daemon.server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://x')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(url.pathname === '/api/boards' ? empty : { project_id: PROJECT }))
  })
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } })
  await page.goto(host.url)
  await page.locator('.welcome').waitFor({ timeout: 10000 })
  const origin = `http://127.0.0.1:${daemon.port}`
  await page.getByText('MCP 未连接 · 复制客户端配置').click()
  const welcome = await page.locator('.welcome').innerText()
  assert.ok(welcome.includes(`${origin}/mcp`), welcome)
  assert.ok(!welcome.includes('vscode-webview'), 'Welcome shows no webview origin')
  await page.getByRole('button', { name: /工作白盒/ }).click()
  await page.getByText('接入自己的自动化流程').click()
  const harness = await page.locator('.harness-empty').innerText()
  assert.ok(harness.includes(`${origin}/api/runs?project_id=${PROJECT}`), harness)
  assert.ok(!harness.includes('vscode-webview'), 'HarnessView shows no webview origin')
})

test('IDE sidebar without a verified origin: no guessed address in any copyable text', async (t) => {
  const daemon = await startDaemon()
  const host = await startHost(daemon, { withoutOrigin: true })
  const browser = await chromium.launch({ executablePath: browserPath() })
  t.after(async () => {
    await browser.close()
    host.bridge.dispose()
    host.server.closeAllConnections?.()
    host.server.close()
    daemon.server.close()
  })
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: host.url })
  const page = await context.newPage()
  await page.goto(host.url)
  await page.locator('header .project strong').waitFor({ timeout: 10000 })
  // 提要求 → 复制: the prompt keeps the MCP check but drops the HTTP line.
  await page.locator('.canvas button', { hasText: '登录校验' }).first().click()
  const drawer = page.locator('.drawer')
  await drawer.getByRole('button', { name: '提要求' }).click()
  await drawer.getByLabel('修改要求').fill('检查提示')
  await drawer.getByRole('button', { name: /复制/ }).first().click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.ok(copied.includes('get_cold_start_context'), copied)
  for (const bad of ['若使用 HTTP', 'undefined', 'vscode-webview://', 'http://'])
    assert.ok(!copied.includes(bad), `copied prompt has ${bad}: ${copied}`)
  await drawer.getByRole('button', { name: '关闭详情' }).click()
  // Writes still work without an origin: it only feeds copyable snippets.
  await page.getByRole('button', { name: '更多' }).click()
  await page.getByRole('button', { name: '重新扫描代码线索' }).click()
  await waitWrite(daemon, (w) => w.path === '/api/projects/rescan')
  const text = await page.locator('body').innerText()
  assert.ok(!text.includes('vscode-webview') && !text.includes('undefined/'), 'page shows no guessed origin')
})

async function waitWrite(daemon, match, timeout = 5000) {
  const start = Date.now()
  for (;;) {
    const hit = daemon.writes().find(match)
    if (hit) return hit
    if (Date.now() - start > timeout) throw new Error(`write not seen: ${JSON.stringify(daemon.writes())}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
