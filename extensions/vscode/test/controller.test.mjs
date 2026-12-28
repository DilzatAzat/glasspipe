import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir, waitFor, sleep } from './helpers.mjs'
import { createFake, fakeView, loadController } from './vscodeStub.mjs'

// Fake CLI: answers per folder, optionally held open until released.
function fakeCli() {
  const calls = []
  const holds = new Map()
  const fn = (dir, opts) => {
    const name = dir.split('/').pop()
    const call = { dir, name, aborted: false }
    calls.push(call)
    opts.signal?.addEventListener('abort', () => (call.aborted = true))
    const result = () => ({
      project_id: name,
      project_name: name,
      project_dir: dir,
      port: 3100,
      url: `http://127.0.0.1:3100/?project=${name}`,
    })
    if (!holds.has(name)) return Promise.resolve(result())
    return new Promise((resolve, reject) => {
      holds.get(name).push(() => resolve(result()))
      opts.signal?.addEventListener('abort', () => {
        const e = new Error('aborted')
        e.name = 'AbortError'
        reject(e)
      })
    })
  }
  return {
    fn,
    calls,
    hold: (name) => holds.set(name, []),
    release: (name) => {
      for (const go of holds.get(name) ?? []) go()
      holds.delete(name)
    },
    count: (name) => calls.filter((c) => c.name === name).length,
  }
}

function setup({ multi = true } = {}) {
  const root = tempDir('gp-ctl-')
  for (const n of ['A', 'B']) mkdirSync(join(root, n))
  const fake = createFake()
  const A = fake.folder('A', join(root, 'A'))
  const B = fake.folder('B', join(root, 'B'))
  fake.folders = multi ? [A, B] : [A]
  const cli = fakeCli()
  const { MapController } = loadController(fake)
  const controller = new MapController(fake.context, fake.log, { openProject: cli.fn })
  const file = (folder) => fake.vscode.Uri.file(join(folder.uri.fsPath, 'index.ts'))
  return { fake, A, B, cli, controller, file, root }
}

test('P1-1: after the view is disposed, glasspipe.open follows the newly active folder', async () => {
  const { fake, A, B, cli, controller, file } = setup()
  fake.setActive(file(A))
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => view.states().includes('ready:A'))
  view.dispose()
  fake.setActive(file(B))
  await controller.openInBrowser()
  assert.deepEqual(fake.opened, ['http://127.0.0.1:3100/?project=B'])
  assert.equal(cli.count('B'), 1)
})

test('P1-1: the view-less command never reuses a binding for another folder', async () => {
  const { fake, A, B, controller, file } = setup()
  fake.setActive(file(A))
  await controller.openInBrowser()
  fake.setActive(file(B))
  await controller.openInBrowser()
  fake.setActive(file(A))
  await controller.openInBrowser()
  assert.deepEqual(fake.opened, [
    'http://127.0.0.1:3100/?project=A',
    'http://127.0.0.1:3100/?project=B',
    'http://127.0.0.1:3100/?project=A',
  ])
})

test('P1-1: with the view open, a matching ready binding is reused without another CLI run', async () => {
  const { fake, A, cli, controller, file } = setup()
  fake.setActive(file(A))
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => view.states().includes('ready:A'))
  await controller.openInBrowser()
  assert.deepEqual(fake.opened, ['http://127.0.0.1:3100/?project=A'])
  assert.equal(cli.count('A'), 1)
})

test('P1-2: ambiguous open without a view asks once, then opens the chosen folder once', async () => {
  const { fake, B, cli, controller } = setup()
  fake.quickPick = (items) => items.find((i) => i.label === 'B')
  await controller.openInBrowser()
  assert.equal(fake.quickPicks, 1)
  assert.equal(fake.state.get('glasspipe.pinnedFolder'), B.uri.toString())
  assert.deepEqual(fake.opened, ['http://127.0.0.1:3100/?project=B'])
  assert.equal(cli.count('B'), 1)
})

test('P1-2: ambiguous open with the view shows B in the sidebar and opens it once', async () => {
  const { fake, cli, controller } = setup()
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => view.states().includes('ambiguous'))
  fake.quickPick = (items) => items.find((i) => i.label === 'B')
  await controller.openInBrowser()
  await waitFor(() => view.states().includes('ready:B'))
  assert.equal(fake.quickPicks, 1)
  assert.deepEqual(fake.opened, ['http://127.0.0.1:3100/?project=B'])
  assert.equal(cli.count('B'), 1, 'sidebar and command share one CLI run')
})

test('P1-2: cancelling or choosing "follow editor" with no editor ends without another prompt', async () => {
  const { fake, cli, controller } = setup()
  fake.quickPick = () => undefined
  await controller.openInBrowser()
  fake.quickPick = (items) => items.find((i) => !i.uri)
  await controller.openInBrowser()
  assert.equal(fake.quickPicks, 2, 'one prompt per command, no recursion')
  assert.deepEqual(fake.opened, [])
  assert.equal(cli.calls.length, 0)
})

test('P2-1: repeated editor changes within the loading folder reuse one CLI run', async () => {
  const { fake, A, B, cli, controller, file } = setup()
  cli.hold('B')
  fake.setActive(file(A))
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => view.states().includes('ready:A'))
  fake.setActive(file(B))
  fake.setActive(fake.vscode.Uri.file(join(B.uri.fsPath, 'other.ts')))
  fake.setActive(file(B))
  await sleep(20)
  assert.equal(cli.count('B'), 1)
  assert.equal(view.states().filter((s) => s === 'loading').length, 2, 'A then B, no repeated loading')
  cli.release('B')
  await waitFor(() => view.states().includes('ready:B'))
  assert.equal(cli.count('B'), 1)
})

test('P2-1: switching folders, forcing a refresh or disposing cancels the in-flight run', async () => {
  const { fake, A, B, cli, controller, file } = setup()
  cli.hold('A')
  fake.setActive(file(A))
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => cli.count('A') === 1)
  fake.setActive(file(B))
  await waitFor(() => view.states().includes('ready:B'))
  assert.equal(cli.calls.find((c) => c.name === 'A').aborted, true, 'folder switch cancels A')

  cli.hold('B')
  view.send({ type: 'refresh' })
  await waitFor(() => cli.count('B') === 2)
  view.send({ type: 'refresh' })
  await waitFor(() => cli.count('B') === 3)
  assert.equal(cli.calls.filter((c) => c.name === 'B')[1].aborted, true, 'forced refresh restarts the run')
  view.dispose()
  assert.equal(cli.calls.filter((c) => c.name === 'B')[2].aborted, true, 'dispose cancels')
  cli.release('B')
})

test('P0-2: controller follows pinned → active → ambiguous, with no stale folder', async () => {
  const { fake, A, B, controller, file } = setup()
  fake.setActive(file(A))
  const view = fakeView()
  controller.attach(view)
  await waitFor(() => view.states().at(-1) === 'ready:A')
  fake.setActive(fake.vscode.Uri.parse('untitled:Untitled-1'))
  assert.equal(view.states().at(-1), 'ambiguous', 'untitled editor')
  fake.setActive(file(B))
  await waitFor(() => view.states().at(-1) === 'ready:B')
  fake.setActive(fake.vscode.Uri.file('/outside/workspace/file.ts'))
  assert.equal(view.states().at(-1), 'ambiguous', 'file outside every folder')
  fake.setActive(undefined)
  assert.equal(view.states().at(-1), 'ambiguous', 'no editor')
  fake.setActive(file(B))
  await waitFor(() => view.states().at(-1) === 'ready:B', { label: 'back to B' })
  // Pin A, then unpin (follow editor) while editing B.
  fake.quickPick = (items) => items.find((i) => i.label === 'A')
  await controller.selectFolder()
  await waitFor(() => view.states().at(-1) === 'ready:A')
  fake.quickPick = (items) => items.find((i) => !i.uri)
  await controller.selectFolder()
  await waitFor(() => view.states().at(-1) === 'ready:B', { label: 'unpin follows editor' })
  assert.equal(fake.state.get('glasspipe.pinnedFolder'), undefined)
})
