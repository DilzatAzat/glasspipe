import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { load, tempDir } from './helpers.mjs'

const { guardSource, clampLine, segments, isSensitiveName, PathRejected } = load('pathGuard')

function fixture() {
  const root = tempDir('gp-guard-root-')
  const outside = tempDir('gp-guard-outside-')
  mkdirSync(join(root, 'src/deep'), { recursive: true })
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, 'node_modules/pkg'), { recursive: true })
  writeFileSync(join(root, 'src/app.ts'), 'a\nb\nc\n')
  writeFileSync(join(root, 'src/deep/中文 文件.ts'), 'x\n')
  writeFileSync(join(root, '.git/config'), '[core]\n')
  writeFileSync(join(root, 'node_modules/pkg/index.js'), '')
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  writeFileSync(join(root, '.env.local'), 'SECRET=1\n')
  writeFileSync(join(root, 'server.pem'), 'pem')
  writeFileSync(join(root, 'id_rsa'), 'key')
  writeFileSync(join(root, 'id_rsa.pub'), 'pub')
  writeFileSync(join(outside, 'secret.ts'), 'outside')
  symlinkSync(join(outside, 'secret.ts'), join(root, 'src/escape.ts'))
  symlinkSync(outside, join(root, 'linked-dir'))
  symlinkSync(join(root, '.env'), join(root, 'src/env-link.ts'))
  symlinkSync(join(root, 'src/app.ts'), join(root, 'src/alias.ts'))
  return { root, outside }
}

const rejects = (root, p, line) => assert.throws(() => guardSource(root, p, line), PathRejected, String(p))

test('pathGuard accepts regular files inside the bound folder', () => {
  const { root } = fixture()
  assert.deepEqual(guardSource(root, 'src/app.ts', 2), { file: join(root, 'src/app.ts'), rel: 'src/app.ts', line: 2 })
  assert.equal(guardSource(root, './src//app.ts').rel, 'src/app.ts')
  assert.equal(guardSource(root, 'src\\app.ts').file, join(root, 'src/app.ts'))
  assert.equal(guardSource(root, 'src/deep/中文 文件.ts').rel, 'src/deep/中文 文件.ts')
  assert.equal(guardSource(root, 'id_rsa.pub').rel, 'id_rsa.pub')
  // An internal symlink to an allowed file resolves to its real target.
  assert.equal(guardSource(root, 'src/alias.ts').file, join(root, 'src/app.ts'))
  assert.equal(guardSource(root, 'src/app.ts', 2.9).line, 2)
})

test('pathGuard rejects traversal, absolute, home, drive and null-byte paths', () => {
  const { root } = fixture()
  for (const p of [
    '../etc/passwd',
    'src/../../x',
    'src/..',
    '/etc/passwd',
    join(root, 'src/app.ts'),
    '~/x.ts',
    '~',
    'C:/Windows/win.ini',
    'c:\\x',
    'D:relative',
    '\\\\server\\share\\x',
    'src/app.ts\0.png',
    '',
    '.',
    './',
    42,
    null,
    'x'.repeat(5000),
  ])
    rejects(root, p)
})

test('pathGuard rejects .git, node_modules, .env* and secret files', () => {
  const { root } = fixture()
  for (const p of [
    '.git/config',
    'src/.git',
    'node_modules/pkg/index.js',
    '.env',
    '.ENV.local',
    '.env.local',
    'server.pem',
    'certs/a.KEY',
    'a.p12',
    'a.pfx',
    'id_rsa',
    'id_ed25519.bak',
    '.npmrc',
    'credentials.json',
    'service-account.json',
  ])
    rejects(root, p)
  for (const name of ['.env.production', 'x.jks', 'release.keystore', '.netrc', '.pgpass']) assert.ok(isSensitiveName(name), name)
  for (const name of ['env.ts', 'keys.ts', 'id_rsa.pub', 'credentials.ts']) assert.ok(!isSensitiveName(name), name)
})

test('pathGuard blocks symlink escapes and links to secret files', () => {
  const { root } = fixture()
  rejects(root, 'src/escape.ts')
  rejects(root, 'linked-dir/secret.ts')
  rejects(root, 'src/env-link.ts')
})

test('pathGuard rejects missing paths, directories, bad lines and a missing root', () => {
  const { root } = fixture()
  rejects(root, 'src/nope.ts')
  rejects(root, 'src')
  rejects(root, 'src/app.ts', Number.NaN)
  rejects(root, 'src/app.ts', Infinity)
  rejects(root, 'src/app.ts', '3')
  rejects(join(root, 'gone'), 'src/app.ts')
  assert.deepEqual(segments('a/./b'), ['a', 'b'])
})

test('clampLine converts 1-based lines to clamped 0-based positions', () => {
  assert.equal(clampLine(1, 10), 0)
  assert.equal(clampLine(5, 10), 4)
  assert.equal(clampLine(10, 10), 9)
  assert.equal(clampLine(11, 10), 9)
  assert.equal(clampLine(99999, 3), 2)
  assert.equal(clampLine(0, 10), 0)
  assert.equal(clampLine(-7, 10), 0)
  assert.equal(clampLine(3.7, 10), 2)
  assert.equal(clampLine(undefined, 10), 0)
  assert.equal(clampLine(Number.NaN, 10), 0)
  assert.equal(clampLine(5, 0), 0)
  assert.equal(clampLine(5, 1), 0)
})
