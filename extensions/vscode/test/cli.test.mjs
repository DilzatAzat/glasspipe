import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { load, tempDir } from './helpers.mjs'

const { resolveCli, cliArgs, validateResult, openProject, CliFailure } = load('cli')

/** Fake CLI: records argv, then prints what FAKE_MODE asks for. */
function fakeCli(dir, name = 'glasspipe') {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('fs')
const argv = process.argv.slice(2)
if (process.env.FAKE_LOG) fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv, cwd: process.cwd() }))
const dir = argv.at(-1)
const port = Number(argv[argv.indexOf('--port') + 1]) || 3100
const id = process.env.FAKE_ID || 'demo-1'
const mode = process.env.FAKE_MODE || 'ok'
const out = { project_id: id, project_name: 'demo', project_dir: dir, url: 'http://127.0.0.1:' + port + '/?project=' + encodeURIComponent(id), version: '1.3.0', instance_id: 'inst', created: false }
if (mode === 'wrong-dir') out.project_dir = '/somewhere/else'
if (mode === 'wrong-host') out.url = 'http://localhost:' + port + '/?project=' + id
if (mode === 'remote-url') out.url = 'http://evil.example:' + port + '/?project=' + id
if (mode === 'exit4') { console.error('port conflict'); process.exit(4) }
if (mode === 'exit9') { console.error('boom\\nsecond line'); process.exit(9) }
if (mode === 'garbage') { console.log('not json'); process.exit(0) }
if (mode === 'hang') setTimeout(() => {}, 60000)
else console.log(JSON.stringify(out))
`,
  )
  chmodSync(file, 0o755)
  return file
}

const env = (over = {}) => ({ ...process.env, PATH: '/usr/bin:/bin', ...over })

test('resolveCli: explicit cliPath must be absolute, executable and outside the workspace', () => {
  const tools = tempDir('gp-cli-tools-')
  const ws = tempDir('gp-cli-ws-')
  const good = fakeCli(tools)
  const local = fakeCli(join(ws, 'node_modules/.bin'))
  assert.equal(resolveCli({ cliPath: good, workspaceRoots: [ws], env: env(), extraDirs: [] }).file, good)
  const bad = [
    ['glasspipe', 'invalid'],
    ['./bin/glasspipe', 'invalid'],
    ['~/bin/glasspipe', 'invalid'],
    [local, 'invalid'],
    [join(tools, 'nope'), 'missing'],
    [tools, 'missing'],
  ]
  for (const [cliPath, kind] of bad)
    assert.throws(
      () => resolveCli({ cliPath, workspaceRoots: [ws], env: env(), extraDirs: [] }),
      (e) => e instanceof CliFailure && e.kind === kind,
      cliPath,
    )
  // A symlink outside the workspace that points into it is still refused.
  const link = join(tools, 'linked-glasspipe')
  symlinkSync(local, link)
  assert.throws(() => resolveCli({ cliPath: link, workspaceRoots: [ws], env: env(), extraDirs: [] }), CliFailure)
  const plain = join(tools, 'not-exec')
  writeFileSync(plain, '')
  assert.throws(() => resolveCli({ cliPath: plain, workspaceRoots: [ws], env: env(), extraDirs: [] }), CliFailure)
})

test('resolveCli: PATH search skips relative entries and workspace directories', () => {
  const tools = tempDir('gp-cli-path-')
  const ws = tempDir('gp-cli-ws-')
  fakeCli(join(ws, 'bin'))
  fakeCli(join(ws, 'node_modules/.bin'))
  const global = fakeCli(tools)
  const PATH = ['', '.', 'node_modules/.bin', join(ws, 'bin'), join(ws, 'node_modules/.bin'), tools].join(':')
  assert.equal(resolveCli({ workspaceRoots: [ws], env: env({ PATH }), extraDirs: [] }).file, global)
  assert.throws(
    () => resolveCli({ workspaceRoots: [ws], env: env({ PATH: [join(ws, 'bin'), '.'].join(':') }), extraDirs: [] }),
    (e) => e instanceof CliFailure && e.kind === 'missing',
  )
})

test('resolveCli: .mjs launchers run through an absolute node binary', () => {
  const tools = tempDir('gp-cli-mjs-')
  const launcher = join(tools, 'glasspipe.mjs')
  writeFileSync(launcher, '')
  chmodSync(launcher, 0o755)
  const nodeDir = join(process.execPath, '..')
  const cmd = resolveCli({ cliPath: launcher, workspaceRoots: [], env: env({ PATH: nodeDir }), extraDirs: [] })
  assert.ok(cmd.file.endsWith('node'))
  assert.ok(cmd.file.startsWith('/'))
  assert.deepEqual(cmd.prefix, [launcher])
})

test('cliArgs puts the folder after -- and only adds --port when set', () => {
  assert.deepEqual(cliArgs('/w/a b', null), ['--json', '--no-open', '--', '/w/a b'])
  assert.deepEqual(cliArgs('/w/-rf', 4100), ['--json', '--no-open', '--port', '4100', '--', '/w/-rf'])
})

test('validateResult checks project_id, project_dir realpath and the exact loopback URL', () => {
  const dir = '/real/project'
  const url = (id, port = 3100, host = '127.0.0.1') => `http://${host}:${port}/?project=${encodeURIComponent(id)}`
  const ok = { project_id: 'a b/ç', project_name: 'x', project_dir: dir, url: url('a b/ç'.replace('/', '')) }
  ok.project_id = 'a bç'
  ok.url = url('a bç')
  const good = validateResult(`diagnostic line\n${JSON.stringify({ ...ok, instance_id: 'i', version: '1.3.0' })}\n`, dir)
  assert.deepEqual(good, { ...ok, port: 3100, instance_id: 'i', version: '1.3.0' })
  assert.equal(validateResult(JSON.stringify({ ...ok, url: url('a bç', 4100) }), dir, 4100).port, 4100)
  const bad = [
    'not json',
    '',
    '[]',
    JSON.stringify({ ...ok, project_dir: '/real/project/' }),
    JSON.stringify({ ...ok, project_dir: '/real/other' }),
    JSON.stringify({ ...ok, project_dir: undefined }),
    JSON.stringify({ ...ok, project_id: '' }),
    JSON.stringify({ ...ok, project_id: ' a bç' }),
    JSON.stringify({ ...ok, project_id: 'a\nb', url: url('a\nb') }),
    JSON.stringify({ ...ok, project_id: 'x'.repeat(201) }),
    JSON.stringify({ ...ok, project_id: 7 }),
    JSON.stringify({ ...ok, project_name: null }),
    JSON.stringify({ ...ok, url: url('a bç', 3100, 'localhost') }),
    JSON.stringify({ ...ok, url: url('a bç', 3100, '0.0.0.0') }),
    JSON.stringify({ ...ok, url: url('a bç', 3100, '[::1]') }),
    JSON.stringify({ ...ok, url: url('other') }),
    JSON.stringify({ ...ok, url: url('a bç').replace('http:', 'https:') }),
    JSON.stringify({ ...ok, url: url('a bç') + '&x=1' }),
    JSON.stringify({ ...ok, url: url('a bç').replace('/?', '/evil?') }),
    JSON.stringify({ ...ok, url: url('a bç', 99999) }),
    JSON.stringify({ ...ok, url: url('a bç', '03100') }),
    JSON.stringify({ ...ok, url: 'http://127.0.0.1:3100@evil.example/?project=a%20b%C3%A7' }),
  ]
  for (const out of bad) assert.throws(() => validateResult(out, dir), (e) => e instanceof CliFailure && e.kind === 'protocol', out)
  // Port override must match what the CLI reports.
  assert.throws(() => validateResult(JSON.stringify(ok), dir, 4100), CliFailure)
})

test('openProject runs the CLI with execFile (no shell) and validates the result', async () => {
  const tools = tempDir('gp-run-tools-')
  const root = tempDir('gp-run-')
  const folder = join(root, 'a; touch pwned $(id) `id`')
  mkdirSync(folder)
  const linked = join(root, 'link')
  symlinkSync(folder, linked)
  const cli = fakeCli(tools)
  const log = join(root, 'argv.json')
  const result = await openProject(linked, {
    cliPath: cli,
    port: 4123,
    workspaceRoots: [linked],
    env: env({ FAKE_LOG: log }),
    extraDirs: [],
  })
  assert.equal(result.project_dir, folder, 'symlinked folder resolved to its realpath')
  assert.equal(result.port, 4123)
  assert.equal(result.url, 'http://127.0.0.1:4123/?project=demo-1')
  const seen = JSON.parse(readFileSync(log, 'utf8'))
  assert.deepEqual(seen.argv, ['--json', '--no-open', '--port', '4123', '--', folder])
  assert.notEqual(seen.cwd, folder, 'CLI does not run inside the workspace')
  assert.ok(!existsSync(join(root, 'pwned')) && !existsSync(join(folder, 'pwned')), 'no shell interpolation')
})

test('openProject maps CLI failures to readable errors', async () => {
  const tools = tempDir('gp-fail-tools-')
  const folder = tempDir('gp-fail-')
  const cli = fakeCli(tools)
  const run = (mode, extra = {}) =>
    openProject(folder, { cliPath: cli, workspaceRoots: [folder], env: env({ FAKE_MODE: mode }), extraDirs: [], ...extra })
  const kinds = { 'wrong-dir': 'protocol', 'wrong-host': 'protocol', 'remote-url': 'protocol', garbage: 'protocol', exit4: 'conflict', exit9: 'failed' }
  for (const [mode, kind] of Object.entries(kinds))
    await assert.rejects(run(mode), (e) => e instanceof CliFailure && e.kind === kind, mode)
  await assert.rejects(run('exit9'), /boom/)
  await assert.rejects(run('hang', { timeoutMs: 300 }), (e) => e instanceof CliFailure && e.kind === 'timeout')
  const abort = new AbortController()
  const pending = run('hang', { signal: abort.signal })
  abort.abort()
  await assert.rejects(pending, (e) => e.name === 'AbortError')
  await assert.rejects(
    openProject(join(folder, 'missing'), { cliPath: cli, workspaceRoots: [], env: env(), extraDirs: [] }),
    (e) => e instanceof CliFailure && e.kind === 'invalid',
  )
  await assert.rejects(
    openProject(folder, { workspaceRoots: [folder], env: env({ PATH: '' }), extraDirs: [] }),
    (e) => e instanceof CliFailure && e.kind === 'missing',
  )
})
