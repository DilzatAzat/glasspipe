import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { load } from './helpers.mjs'

const { renderPage, contentSecurityPolicy, missingPage } = load('html')
const index = readFileSync(fileURLToPath(new URL('../media/web/index.html', import.meta.url)), 'utf8')
const asset = (rel) => `https://file+.vscode-resource.vscode-cdn.net/ext/media/web/${rel}`
const opts = { cspSource: 'https://*.vscode-cdn.net', asset, nonce: 'abc123XYZ' }

test('CSP is nonce-only with no network or framing', () => {
  const csp = contentSecurityPolicy(opts.cspSource, 'n0nce')
  for (const part of ["default-src 'none'", "script-src 'nonce-n0nce'", "connect-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"])
    assert.ok(csp.includes(part), part)
  assert.ok(!/script-src[^;]*(unsafe-inline|unsafe-eval|\*|https?:)/.test(csp))
})

test('bundled index.html is rewritten to webview URIs and tagged with the host marker', () => {
  const html = renderPage(index, opts)
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="[^"]*connect-src &#39;none&#39;|connect-src 'none'/)
  assert.ok(html.includes(`content="${contentSecurityPolicy(opts.cspSource, opts.nonce).replace(/"/g, '&quot;')}"`))
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
  assert.ok(scripts.length >= 2)
  assert.ok(scripts.every((s) => s.includes('nonce="abc123XYZ"')), scripts.join('\n'))
  assert.ok(html.indexOf('__GLASSPIPE_HOST__') < html.indexOf('type="module"'), 'marker before bundle')
  assert.ok(html.includes('"mode":"vscode"'))
  for (const [, value] of html.matchAll(/\s(?:src|href)="([^"]*)"/g)) assert.ok(value.startsWith(asset('')), value)
  assert.ok(html.includes(asset('pipeline.svg')))
  assert.ok(!/(src|href)="\//.test(html), 'no root-relative URLs left')
})

test('unsafe asset paths are dropped and shipped CSP/nonces are replaced', () => {
  const evil = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><script nonce="theirs" src="/a.js"></script></head><body>
<img src="/../secret"><link href="/assets/x.js.map"><img src="/.hidden"><a href="https://example.com/">x</a><img src="//evil.example/x"></body></html>`
  const html = renderPage(evil, opts)
  assert.ok(!html.includes('default-src *'))
  assert.ok(html.includes('src=""') && html.includes('href=""'))
  assert.ok(!html.includes('secret') && !html.includes('.map') && !html.includes('.hidden'))
  assert.ok(html.includes('https://example.com/'), 'absolute links untouched (CSP blocks loads)')
  assert.throws(() => renderPage(index, { ...opts, nonce: 'bad"nonce' }))
  assert.ok(missingPage(opts.cspSource).includes("connect-src 'none'"))
})
