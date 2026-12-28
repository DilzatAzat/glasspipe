// P1-3 / §9: 「在浏览器打开」 stays an optional action, shown only where the host holds a bound project.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
globalThis.window ??= { location: { origin: 'vscode-webview://x', search: '' }, addEventListener() {}, removeEventListener() {} }
const { renderToStaticMarkup, createElement, HostStatePage, HostNotice } = require('../test-dist/webApp.cjs')

const transport = {
  capabilities: { mode: 'ide', readonly: false, canSwitchProject: false, canOpenSource: true, canOpenInBrowser: true },
  apiOrigin: () => undefined,
  openInBrowser() {},
  selectFolder() {},
  refreshHost() {},
}
const render = (el) => renderToStaticMarkup(el)
const OPEN = '在浏览器打开'

test('non-ready host states never offer 在浏览器打开', () => {
  const states = [
    { status: 'empty', message: 'empty' },
    { status: 'ambiguous', message: 'pick', canSelectFolder: true },
    { status: 'loading', message: 'loading' },
    { status: 'untrusted', message: 'untrusted' },
    { status: 'unsupported', message: 'remote' },
    { status: 'unsupported', message: 'virtual', canSelectFolder: true },
    { status: 'error', message: 'cli failed', canRetry: true, canSelectFolder: true },
  ]
  for (const s of states) {
    const html = render(createElement(HostStatePage, { state: { generation: 1, ...s }, transport }))
    assert.ok(!html.includes(OPEN), `${s.status}: ${html}`)
    assert.ok(html.includes(s.message), s.status)
  }
  const ambiguous = render(createElement(HostStatePage, { state: { generation: 1, status: 'ambiguous', message: 'm', canSelectFolder: true }, transport }))
  assert.ok(ambiguous.includes('选择工作区文件夹'))
  const failed = render(createElement(HostStatePage, { state: { generation: 1, status: 'error', message: 'm', canRetry: true }, transport }))
  assert.ok(failed.includes('重试'))
})

test('a bound project whose reads failed still offers 在浏览器打开', () => {
  const html = render(createElement(HostNotice, { transport, message: '无法连接项目服务', retry: () => {}, bound: true }))
  assert.ok(html.includes(OPEN))
  assert.ok(html.includes('重试'))
  const unbound = render(createElement(HostNotice, { transport, message: 'x' }))
  assert.ok(!unbound.includes(OPEN))
})
