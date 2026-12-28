import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from './helpers.mjs'

const { chooseFolder, folderChoices, messages } = load('workspace')

const folder = (name, scheme = 'file') => {
  const s = scheme === 'file' ? `file:///work/${name}` : `${scheme}://host/${name}`
  return { name, uri: { scheme, fsPath: `/work/${name}`, toString: () => s } }
}
const a = folder('a'),
  b = folder('b'),
  v = folder('v', 'vscode-vfs'),
  remote = folder('r', 'vscode-remote')
const ws = (over) => ({ trusted: true, folders: [a, b], ...over })

test('no folder: idle, never launches', () => {
  const s = chooseFolder({ trusted: true, folders: [] })
  assert.deepEqual(s, { kind: 'empty', message: messages.empty })
})

test('untrusted workspace is refused before anything else runs', () => {
  assert.equal(chooseFolder({ trusted: false, folders: [a] }).kind, 'untrusted')
  assert.equal(chooseFolder(ws({ trusted: false, pinned: 'file:///work/a' })).kind, 'untrusted')
})

test('remote and virtual workspaces are unsupported', () => {
  for (const remoteName of ['ssh-remote', 'wsl', 'dev-container', 'codespaces'])
    assert.deepEqual(chooseFolder({ trusted: true, remoteName, folders: [a] }), { kind: 'unsupported', message: messages.remote })
  // Even untrusted remote windows report the remote boundary first (nothing can run there).
  assert.equal(chooseFolder({ trusted: false, remoteName: 'ssh-remote', folders: [a] }).kind, 'unsupported')
  assert.equal(chooseFolder({ trusted: true, folders: [v] }).kind, 'unsupported')
  assert.equal(chooseFolder({ trusted: true, folders: [remote] }).kind, 'unsupported')
  assert.equal(chooseFolder({ trusted: true, folders: [v, remote] }).kind, 'unsupported')
  // A pinned virtual folder in a mixed window is refused, with a way to pick another.
  const mixed = chooseFolder({ trusted: true, folders: [a, v], pinned: v.uri.toString() })
  assert.deepEqual(mixed, { kind: 'unsupported', message: messages.virtual, canSelectFolder: true })
})

test('single local folder is followed automatically', () => {
  const s = chooseFolder({ trusted: true, folders: [a] })
  assert.equal(s.kind, 'ready')
  assert.equal(s.folder, a)
  assert.equal(s.reason, 'single')
})

test('multi-root: pinned > active editor > ambiguous (no other fallback)', () => {
  assert.deepEqual(chooseFolder(ws({})), { kind: 'ambiguous', message: messages.ambiguous, canSelectFolder: true })
  const active = chooseFolder(ws({ active: 'file:///work/b' }))
  assert.deepEqual([active.kind, active.folder, active.reason], ['ready', b, 'active'])
  const pinned = chooseFolder(ws({ pinned: 'file:///work/a', active: 'file:///work/b' }))
  assert.deepEqual([pinned.folder, pinned.reason], [a, 'pinned'])
  // A stale pin (folder removed from the workspace) falls back to following the editor.
  const stale = chooseFolder(ws({ pinned: 'file:///work/gone', active: 'file:///work/a' }))
  assert.deepEqual([stale.folder, stale.reason], [a, 'active'])
  // The previously shown folder is never kept: the snapshot has no such input.
  assert.equal(chooseFolder({ ...ws({}), current: 'file:///work/a' }).kind, 'ambiguous')
})

test('multi-root: unpin → follow editor, untitled/outside editor → ambiguous, back to B → ready(B)', () => {
  const steps = [
    [{ pinned: 'file:///work/a', active: 'file:///work/b' }, 'ready:a'],
    // Unpin while editing B: follow the editor at once.
    [{ active: 'file:///work/b' }, 'ready:b'],
    // Untitled document or a file outside every folder: no owning folder.
    [{ active: undefined }, 'ambiguous'],
    [{ active: 'untitled:Untitled-1' }, 'ambiguous'],
    [{ active: 'file:///elsewhere/x.ts' }, 'ambiguous'],
    // Back to a file in B.
    [{ active: 'file:///work/b' }, 'ready:b'],
  ]
  for (const [over, expected] of steps) {
    const s = chooseFolder(ws(over))
    assert.equal(s.kind === 'ready' ? `ready:${s.folder.name}` : s.kind, expected, JSON.stringify(over))
  }
  // An editor in a virtual folder never selects it.
  assert.equal(chooseFolder({ trusted: true, folders: [a, v], active: v.uri.toString() }).kind, 'ambiguous')
})

test('QuickPick lists local folders and a follow-editor choice', () => {
  const items = folderChoices({ trusted: true, folders: [a, v, b], pinned: 'file:///work/b' })
  assert.deepEqual(
    items.map((i) => [i.label, i.uri, !!i.picked]),
    [
      ['a', 'file:///work/a', false],
      ['b', 'file:///work/b', true],
      ['跟随活动编辑器', undefined, false],
    ],
  )
  assert.equal(folderChoices({ trusted: true, folders: [a] }).length, 1)
})
