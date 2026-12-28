import { readFileSync, realpathSync } from 'node:fs'
import * as vscode from 'vscode'
import { Bridge, type BridgeBinding } from './bridge'
import { CliFailure, openProject, type ProjectBinding } from './cli'
import { missingPage, renderPage } from './html'
import { clampLine, type GuardedSource } from './pathGuard'
import { chooseFolder, folderChoices, type Selection, type WorkspaceSnapshot } from './workspace'

export const VIEW_ID = 'glasspipe.map'
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}\/\?project=[^#\s]+$/

type Bound = { key: string; folder: vscode.WorkspaceFolder; project: ProjectBinding; folderReal: string }
type Pending = { key: string; promise: Promise<Bound>; abort: AbortController }

export interface ControllerDeps {
  /** Replaced in tests; defaults to running the verified local CLI. */
  openProject?: typeof openProject
}

const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError'

/**
 * One controller per window. It owns the folder choice and the verified CLI binding;
 * the bridge owns this window's requests and socket. Nothing here stops the daemon.
 */
export class MapController implements vscode.Disposable {
  private view: vscode.WebviewView | undefined
  private bridge: Bridge | undefined
  private pinned: string | undefined
  /** Last verified binding. Reused only when it matches the folder chosen from a fresh snapshot. */
  private current: Bound | undefined
  /** In-flight CLI run, shared by the sidebar and `glasspipe.open` for the same folder. */
  private pending: Pending | undefined
  /** Folder the sidebar is showing or loading. */
  private target: string | undefined
  private attempt = 0
  private readonly openProject: typeof openProject
  private readonly disposables: vscode.Disposable[] = []

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.LogOutputChannel,
    deps: ControllerDeps = {},
  ) {
    this.openProject = deps.openProject ?? openProject
    this.pinned = context.workspaceState.get<string>('glasspipe.pinnedFolder')
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.sync()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.sync()),
      vscode.window.onDidChangeActiveTextEditor(() => {
        if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) this.sync()
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('glasspipe')) {
          // CLI path or port changed: no earlier binding can be trusted.
          this.cancelPending()
          this.current = undefined
          this.sync(true)
        }
      }),
    )
  }

  private snapshot(): WorkspaceSnapshot<vscode.WorkspaceFolder> {
    const editor = vscode.window.activeTextEditor
    const active = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined
    return {
      trusted: vscode.workspace.isTrusted,
      remoteName: vscode.env.remoteName,
      folders: vscode.workspace.workspaceFolders ?? [],
      pinned: this.pinned,
      active: active?.uri.toString(),
    }
  }

  attach(view: vscode.WebviewView) {
    this.detach()
    this.view = view
    const webRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'web')
    view.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [webRoot] }
    const bridge = new Bridge({
      post: (message) => void view.webview.postMessage(message),
      openSource: (source) => this.openSource(source),
      openInBrowser: (url) => this.openUrl(url),
      selectFolder: () => void this.selectFolder(),
      refresh: () => this.sync(true),
      warn: (message) => this.log.warn(message),
    })
    this.bridge = bridge
    view.webview.html = this.page(view.webview, webRoot)
    const inbound = view.webview.onDidReceiveMessage((m) => bridge.handle(m))
    view.onDidDispose(() => {
      inbound.dispose()
      if (this.view === view) this.detach()
    })
    this.sync(true)
  }

  /** Closing the view forgets this window's binding; the shared daemon keeps running. */
  private detach() {
    this.attempt++
    this.cancelPending()
    this.current = undefined
    this.target = undefined
    this.bridge?.dispose()
    this.bridge = undefined
    this.view = undefined
  }

  private cancelPending() {
    this.pending?.abort.abort()
    this.pending = undefined
  }

  private page(webview: vscode.Webview, webRoot: vscode.Uri) {
    let index: string
    try {
      index = readFileSync(vscode.Uri.joinPath(webRoot, 'index.html').fsPath, 'utf8')
    } catch {
      return missingPage(webview.cspSource)
    }
    return renderPage(index, {
      cspSource: webview.cspSource,
      asset: (rel) => webview.asWebviewUri(vscode.Uri.joinPath(webRoot, ...rel.split('/'))).toString(),
    })
  }

  /** Re-evaluates the folder choice. `force` re-runs the CLI even for the same folder. */
  sync(force = false) {
    const bridge = this.bridge
    if (!bridge) return
    const selection: Selection<vscode.WorkspaceFolder> = chooseFolder(this.snapshot())
    if (selection.kind !== 'ready') {
      this.attempt++
      this.cancelPending()
      this.current = undefined
      this.target = undefined
      bridge.setStatus(selection.kind, selection.message, { canSelectFolder: selection.canSelectFolder })
      return
    }
    const key = selection.folder.uri.toString()
    // Same folder already shown, loading or failed: keep it (refresh or a folder change retries).
    if (!force && this.target === key) return
    void this.show(selection.folder, force)
  }

  private async show(folder: vscode.WorkspaceFolder, force: boolean) {
    const bridge = this.bridge!
    const attempt = ++this.attempt
    this.target = folder.uri.toString()
    const multi = (vscode.workspace.workspaceFolders?.length ?? 0) > 1
    bridge.setStatus('loading', `正在打开「${folder.name}」的项目地图…`)
    try {
      const binding = await this.ensure(folder, force)
      if (attempt !== this.attempt || this.bridge !== bridge) return
      bridge.bind({
        project_id: binding.project.project_id,
        project_name: binding.project.project_name,
        folder_name: folder.name,
        folder: binding.folderReal,
        port: binding.project.port,
        url: binding.project.url,
      } satisfies BridgeBinding)
    } catch (error) {
      if (attempt !== this.attempt || this.bridge !== bridge || isAbort(error)) return
      const message = error instanceof CliFailure ? error.message : '无法启动 glasspipe，请查看输出面板。'
      this.log.error(`打开项目失败：${error instanceof Error ? error.message : String(error)}`)
      bridge.setStatus('error', message, { canRetry: true, canSelectFolder: multi })
    }
  }

  /**
   * Verified binding for `folder`. Reuses the matching binding or in-flight run unless forced;
   * a different folder or a forced refresh cancels the earlier run.
   */
  private ensure(folder: vscode.WorkspaceFolder, force = false): Promise<Bound> {
    const key = folder.uri.toString()
    if (!force && this.current?.key === key) return Promise.resolve(this.current)
    if (!force && this.pending?.key === key) return this.pending.promise
    this.cancelPending()
    const abort = new AbortController()
    const promise: Promise<Bound> = this.resolve(folder, abort.signal).then(
      (bound) => {
        if (this.pending?.promise === promise) {
          this.pending = undefined
          this.current = bound
        }
        return bound
      },
      (error) => {
        if (this.pending?.promise === promise) this.pending = undefined
        throw error
      },
    )
    this.pending = { key, promise, abort }
    return promise
  }

  private async resolve(folder: vscode.WorkspaceFolder, signal?: AbortSignal): Promise<Bound> {
    const config = vscode.workspace.getConfiguration('glasspipe')
    // Machine-scoped settings only: a workspace cannot point the CLI path at its own script.
    const cliPath = config.inspect<string>('cliPath')?.globalValue ?? ''
    const port = config.inspect<number | null>('port')?.globalValue ?? null
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file')
    const project = await this.openProject(folder.uri.fsPath, {
      cliPath,
      port,
      workspaceRoots: folders.map((f) => f.uri.fsPath),
      signal,
    })
    return { key: folder.uri.toString(), folder, project, folderReal: realpathSync(folder.uri.fsPath) }
  }

  /**
   * QuickPick for multi-root windows. Returns the folder now in effect, or undefined when the
   * user cancelled or the choice still leaves no folder (e.g. following an editor outside them).
   */
  async selectFolder(): Promise<vscode.WorkspaceFolder | undefined> {
    const ws = this.snapshot()
    const gate = chooseFolder({ ...ws, pinned: undefined, active: undefined })
    if (gate.kind === 'empty' || gate.kind === 'untrusted' || (gate.kind === 'unsupported' && ws.remoteName)) {
      void vscode.window.showInformationMessage(gate.message)
      return undefined
    }
    const items = folderChoices(ws)
    if (!items.length) return undefined
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Glasspipe：选择工作区文件夹',
      placeHolder: '选择要显示项目地图的文件夹',
    })
    if (!picked) return undefined
    this.pinned = picked.uri
    await this.context.workspaceState.update('glasspipe.pinnedFolder', picked.uri)
    this.sync()
    const selection = chooseFolder(this.snapshot())
    return selection.kind === 'ready' ? selection.folder : undefined
  }

  /** `glasspipe.open`: opens the verified loopback URL for the folder chosen right now. */
  async openInBrowser() {
    let selection = chooseFolder(this.snapshot())
    if (selection.kind === 'ambiguous') {
      // Ask once; cancelling or a still-unclear choice ends the command.
      if (!(await this.selectFolder())) return
      selection = chooseFolder(this.snapshot())
      if (selection.kind === 'ambiguous') return
    }
    if (selection.kind !== 'ready') {
      void vscode.window.showWarningMessage(selection.message)
      return
    }
    const folder = selection.folder
    // Point the sidebar at the same folder first so both share one CLI run instead of cancelling each other.
    this.sync()
    try {
      const bound = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Glasspipe：正在打开项目地图…' },
        () => this.ensure(folder),
      )
      if (bound.key !== folder.uri.toString()) return
      await this.openUrl(bound.project.url)
    } catch (error) {
      if (isAbort(error)) return
      void vscode.window.showErrorMessage(error instanceof CliFailure ? error.message : '无法启动 glasspipe。')
    }
  }

  private async openUrl(url: string) {
    if (!LOOPBACK.test(url)) {
      this.log.warn(`已拒绝打开非本机地址：${url}`)
      return
    }
    await vscode.env.openExternal(vscode.Uri.parse(url, true))
  }

  private async openSource(source: GuardedSource) {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(source.file))
      const line = clampLine(source.line, doc.lineCount)
      const position = new vscode.Position(line, 0)
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(position, position),
        preview: true,
        viewColumn: vscode.ViewColumn.One,
      })
    } catch (error) {
      void vscode.window.showWarningMessage(`无法在编辑器打开 ${source.rel}`)
      this.log.warn(String(error))
    }
  }

  dispose() {
    this.detach()
    for (const d of this.disposables) d.dispose()
  }
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  constructor(private readonly controller: MapController) {}
  resolveWebviewView(view: vscode.WebviewView) {
    this.controller.attach(view)
  }
}
