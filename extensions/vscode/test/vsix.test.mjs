import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const here = fileURLToPath(new URL('..', import.meta.url))
const root = join(here, '../..')
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
const cliPkg = JSON.parse(readFileSync(join(root, 'cli/package.json'), 'utf8'))
const BANNED = ['锚点', '处待核对', '定位失效', '扫描发现', '分支续接', '任务包', '存为备忘']

/** Minimal zip reader (central directory + stored/deflate entries). */
function readZip(file) {
  const buf = readFileSync(file)
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  assert.ok(eocd >= 0, 'end of central directory')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const entries = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50)
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(start, start + size)
    entries.set(name, () => (method === 0 ? raw : inflateRawSync(raw)))
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

test('manifest matches the contract', () => {
  assert.equal(pkg.name, 'glasspipe')
  assert.equal(pkg.displayName, 'Glasspipe')
  assert.equal(pkg.publisher, 'glasspipe')
  // The CLI is the only version source (§7.4.2).
  assert.equal(pkg.version, cliPkg.version)
  assert.equal(pkg.engines.vscode, '^1.85.0')
  assert.equal(pkg.main, './dist/extension.cjs')
  assert.equal(pkg.capabilities.untrustedWorkspaces.supported, false)
  assert.equal(pkg.capabilities.virtualWorkspaces.supported, false)
  const commands = Object.fromEntries(pkg.contributes.commands.map((c) => [c.command, c.title]))
  assert.deepEqual(commands, {
    'glasspipe.open': '在浏览器中打开项目地图',
    'glasspipe.refresh': '刷新项目地图',
    'glasspipe.selectFolder': '选择工作区文件夹',
  })
  assert.deepEqual(pkg.contributes.viewsContainers.activitybar, [{ id: 'glasspipe', title: 'Glasspipe', icon: 'media/activitybar.svg' }])
  assert.deepEqual(pkg.contributes.views.glasspipe, [{ type: 'webview', id: 'glasspipe.map', name: '项目地图' }])
  assert.ok(pkg.activationEvents.includes('onView:glasspipe.map'))
  for (const c of Object.keys(commands)) assert.ok(pkg.activationEvents.includes(`onCommand:${c}`))
  assert.deepEqual(Object.keys(pkg.contributes.configuration.properties).sort(), ['glasspipe.cliPath', 'glasspipe.port'])
})

test('bundle keeps only vscode external and includes ws', () => {
  const bundle = readFileSync(join(here, 'dist/extension.cjs'), 'utf8')
  const requires = new Set([...bundle.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]))
  for (const r of requires) assert.ok(r === 'vscode' || /^(node:)?[a-z_]+$/.test(r), `unexpected require ${r}`)
  assert.ok(!requires.has('ws'), 'ws is bundled')
  assert.ok(bundle.includes('Sec-WebSocket-Key'), 'ws implementation present')
  assert.ok(!/shell:\s*(!0|true)/.test(bundle), 'no shell: true')
})

test('vsix contains the extension, icon and web app, and nothing else', () => {
  const zip = readZip(join(here, `glasspipe-${cliPkg.version}.vsix`))
  const names = [...zip.keys()]
  for (const required of ['extension/package.json', 'extension/dist/extension.cjs', 'extension/media/activitybar.svg', 'extension/media/web/index.html', 'extension.vsixmanifest'])
    assert.ok(names.includes(required), required)
  assert.ok(names.some((n) => /^extension\/media\/web\/assets\/.+\.js$/.test(n)))
  for (const name of names) {
    assert.ok(!name.includes('node_modules'), name)
    assert.ok(!/\.map$/i.test(name), name)
    assert.ok(!/(^|\/)\.(?!.*\.xml$)[^/]+$/.test(name) || name === '[Content_Types].xml', name)
    assert.ok(!/(^|\/)(src|test|test-dist)\//.test(name) && !name.endsWith('.ts'), name)
    assert.ok(/^(extension\/(package\.json|readme\.md|LICENSE\.txt|dist\/extension\.cjs|media\/.+)|extension\.vsixmanifest|\[Content_Types\]\.xml)$/.test(name), `unexpected ${name}`)
  }
  const shipped = JSON.parse(zip.get('extension/package.json')().toString('utf8'))
  assert.equal(shipped.version, cliPkg.version)
  assert.equal(shipped.main, './dist/extension.cjs')
  for (const [name, read] of zip) {
    if (!/\.(js|cjs|html|css|json|md|svg|txt|xml|vsixmanifest)$/.test(name)) continue
    const text = read().toString('utf8')
    for (const word of BANNED) assert.ok(!text.includes(word), `${word} in ${name}`)
  }
})

test('vsix web assets are byte-identical to the current web/dist build', () => {
  const zip = readZip(join(here, `glasspipe-${cliPkg.version}.vsix`))
  const dist = join(root, 'web/dist')
  const walk = (dir, prefix = '') =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n)
      return statSync(p).isDirectory() ? walk(p, `${prefix}${n}/`) : [`${prefix}${n}`]
    })
  const expected = walk(dist).filter((f) => !/\.map$/i.test(f) && !f.split('/').some((p) => p.startsWith('.')))
  const shipped = [...zip.keys()].filter((n) => n.startsWith('extension/media/web/')).map((n) => n.slice('extension/media/web/'.length))
  assert.deepEqual(shipped.sort(), [...expected].sort())
  for (const rel of expected)
    assert.ok(zip.get(`extension/media/web/${rel}`)().equals(readFileSync(join(dist, rel))), `stale ${rel} in vsix`)
  // Bundled index.html must reference the hashed assets that web/dist just produced.
  const index = readFileSync(join(dist, 'index.html'), 'utf8')
  for (const [, ref] of index.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) assert.ok(expected.includes(ref), ref)
})

test('§9: the packaged sidebar bundle is the read-write build and the README no longer says read-only', () => {
  const zip = readZip(join(here, `glasspipe-${cliPkg.version}.vsix`))
  const js = [...zip.keys()].filter((n) => /^extension\/media\/web\/assets\/.+\.js$/.test(n))
  assert.equal(js.length, 1)
  const bundle = zip.get(js[0])().toString('utf8')
  // §9.1: the same five writes on both sides of the bridge.
  const ops = ['createRequest', 'updateRequest', 'deleteRequest', 'rescan', 'deleteRun']
  for (const op of ops) assert.ok(bundle.includes(op), `web ${op}`)
  assert.ok(!bundle.includes('IDE_READ_ONLY'), 'read-only refusal removed')
  const extension = zip.get('extension/dist/extension.cjs')().toString('utf8')
  for (const op of ops) assert.ok(extension.includes(op), `host ${op}`)
  const readme = zip.get('extension/readme.md')().toString('utf8')
  assert.ok(!readme.includes('侧边栏只读'), 'README read-only wording removed')
  assert.ok(readme.includes('确认通过') && readme.includes('还要再改'))
})

test('banned terms are absent from web/src, web/dist and media/web', () => {
  const walk = (dir) =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n)
      return statSync(p).isDirectory() ? walk(p) : [p]
    })
  for (const dir of [join(root, 'web/src'), join(root, 'web/dist'), join(here, 'media/web')])
    for (const file of walk(dir)) {
      const text = readFileSync(file, 'utf8')
      for (const word of BANNED) assert.ok(!text.includes(word), `${word} in ${file}`)
    }
  assert.deepEqual(walk(join(here, 'media/web')).filter((f) => /\.map$|\/\./.test(f)), [])
})
