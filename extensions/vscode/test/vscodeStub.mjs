// Minimal `vscode` API stand-in for MapController tests. Every window/workspace change is
// driven by the test through `fake`, and every outward call is recorded.
import Module from 'node:module'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

function emitter() {
  const listeners = new Set()
  const event = (fn) => {
    listeners.add(fn)
    return { dispose: () => listeners.delete(fn) }
  }
  return { event, fire: (v) => [...listeners].forEach((fn) => fn(v)) }
}

export function createFake() {
  const folderChange = emitter(),
    trust = emitter(),
    editorChange = emitter(),
    config = emitter()
  const fake = {
    folders: [],
    trusted: true,
    remoteName: undefined,
    activeEditor: undefined,
    quickPick: undefined, // (items) => item | undefined
    quickPicks: 0,
    opened: [],
    warnings: [],
    infos: [],
    errors: [],
    state: new Map(),
    folder(name, dir) {
      const uri = Uri.file(dir)
      return { name, uri, index: fake.folders.length }
    },
    setActive(uri) {
      fake.activeEditor = uri ? { document: { uri } } : undefined
      editorChange.fire(fake.activeEditor)
    },
    setFolders(list) {
      fake.folders = list
      folderChange.fire({})
    },
  }

  class Uri {
    constructor(scheme, fsPath) {
      this.scheme = scheme
      this.fsPath = fsPath
      this.path = fsPath
    }
    static file(p) {
      return new Uri('file', p)
    }
    static parse(s) {
      const u = new Uri(s.split(':')[0], '')
      u.raw = s
      return u
    }
    static joinPath(base, ...parts) {
      return new Uri(base.scheme, path.join(base.fsPath, ...parts))
    }
    toString() {
      return this.raw ?? `${this.scheme}://${this.fsPath}`
    }
  }

  const vscode = {
    Uri,
    Position: class {
      constructor(line, character) {
        Object.assign(this, { line, character })
      }
    },
    Range: class {
      constructor(a, b) {
        Object.assign(this, { start: a, end: b })
      }
    },
    ViewColumn: { One: 1 },
    ProgressLocation: { Notification: 15 },
    env: {
      get remoteName() {
        return fake.remoteName
      },
      openExternal: async (uri) => {
        fake.opened.push(uri.toString())
        return true
      },
    },
    workspace: {
      get workspaceFolders() {
        return fake.folders
      },
      get isTrusted() {
        return fake.trusted
      },
      getWorkspaceFolder: (uri) =>
        fake.folders.find((f) => uri.scheme === 'file' && (uri.fsPath === f.uri.fsPath || uri.fsPath.startsWith(f.uri.fsPath + path.sep))),
      getConfiguration: () => ({ inspect: () => ({ globalValue: undefined }) }),
      onDidChangeWorkspaceFolders: folderChange.event,
      onDidGrantWorkspaceTrust: trust.event,
      onDidChangeConfiguration: config.event,
    },
    window: {
      get activeTextEditor() {
        return fake.activeEditor
      },
      onDidChangeActiveTextEditor: editorChange.event,
      showQuickPick: async (items) => {
        fake.quickPicks++
        return fake.quickPick?.(items)
      },
      showWarningMessage: (m) => fake.warnings.push(m),
      showInformationMessage: (m) => fake.infos.push(m),
      showErrorMessage: (m) => fake.errors.push(m),
      withProgress: (_o, task) => task(),
    },
  }
  fake.vscode = vscode
  fake.context = {
    extensionUri: Uri.file('/nonexistent-extension'),
    workspaceState: {
      get: (k) => fake.state.get(k),
      update: async (k, v) => void fake.state.set(k, v),
    },
  }
  fake.log = { warn() {}, error() {}, info() {} }
  return fake
}

let active
const original = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request === 'vscode') return 'vscode'
  return original.call(this, request, ...rest)
}
require.cache.vscode = {
  id: 'vscode',
  filename: 'vscode',
  loaded: true,
  get exports() {
    return active.vscode
  },
}

/** Fresh controller module bound to a fresh fake. */
export function loadController(fake) {
  active = fake
  const file = require.resolve('../test-dist/Sidebar.cjs')
  delete require.cache[file]
  return require(file)
}

/** Fake WebviewView that records posts and lets the test send webview messages. */
export function fakeView() {
  const posts = []
  let receive, disposed
  const view = {
    posts,
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: (u) => u,
      postMessage: async (m) => posts.push(JSON.parse(JSON.stringify(m))),
      onDidReceiveMessage: (fn) => {
        receive = fn
        return { dispose() {} }
      },
    },
    onDidDispose: (fn) => {
      disposed = fn
      return { dispose() {} }
    },
    send: (m) => receive(m),
    dispose: () => disposed?.(),
    states: () => posts.filter((p) => p.type === 'state').map((p) => (p.status === 'ready' ? `ready:${p.project_id}` : p.status)),
  }
  return view
}
