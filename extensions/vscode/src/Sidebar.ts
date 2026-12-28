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

/**
 * One controller per window. It owns the folder choice and the verified CLI binding;
 * the bridge owns this window's requests and socket. Nothing here stops the daemon.
 */
export class MapController implements vscode.Disposable {
  private view: vscode.WebviewView | undefined
  private bridge: Bridge | undefined
  private pinned: string | undefined
  private current: Bound | undefined
  /** Folder whose last CLI run failed; retried only on refresh or a config change. */
  private failed: string | undefined
  private attempt = 0
  private abort: AbortController | undefined
  private readonly disposables: vscode.Disposable[] = []

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.pinned = context.workspaceState.get<string>('glasspipe.pinnedFolder')
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.sync()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.sync()),
      vscode.window.onDidChangeActiveTextEditor(() => {
        if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) this.sync()
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('glasspipe')) this.sync(true)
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
      current: this.current?.key,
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
      selectFolder: () => this.selectFolder(),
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
    this.current = undefined
    this.sync(true)
  }

  private detach() {
    this.abort?.abort()
    this.bridge?.dispose()
    this.bridge = undefined
    this.view = undefined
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
      this.abort?.abort()
      this.attempt++
      this.current = undefined
      this.failed = undefined
      bridge.setStatus(selection.kind, selection.message, { canSelectFolder: selection.canSelectFolder })
      return
    }
    const key = selection.folder.uri.toString()
    if (!force && (this.current?.key === key || this.failed === key)) return
    void this.bind(selection.folder)
  }

  private async bind(folder: vscode.WorkspaceFolder) {
    const bridge = this.bridge!
    const attempt = ++this.attempt
    this.abort?.abort()
    const abort = new AbortController()
    this.abort = abort
    this.current = undefined
    this.failed = undefined
    const multi = (vscode.workspace.workspaceFolders?.length ?? 0) > 1
    bridge.setStatus('loading', `正在打开「${folder.name}」的项目地图…`)
    try {
      const binding = await this.resolve(folder, abort.signal)
      if (attempt !== this.attempt || this.bridge !== bridge) return
      this.current = binding
      const bound: BridgeBinding = {
        project_id: binding.project.project_id,
        project_name: binding.project.project_name,
        folder_name: folder.name,
        folder: binding.folderReal,
        port: binding.project.port,
        url: binding.project.url,
      }
      bridge.bind(bound)
    } catch (error) {
      if (attempt !== this.attempt || this.bridge !== bridge || abort.signal.aborted) return
      const message = error instanceof CliFailure ? error.message : '无法启动 glasspipe，请查看输出面板。'
      this.log.error(`打开项目失败：${error instanceof Error ? error.message : String(error)}`)
      // Following the editor back to this folder should not re-run a failing CLI.
      this.failed = folder.uri.toString()
      bridge.setStatus('error', message, { canRetry: true, canSelectFolder: multi })
    }
  }

  private async resolve(folder: vscode.WorkspaceFolder, signal?: AbortSignal): Promise<Bound> {
    const config = vscode.workspace.getConfiguration('glasspipe')
    // Machine-scoped settings only: a workspace cannot point the CLI path at its own script.
    const cliPath = config.inspect<string>('cliPath')?.globalValue ?? ''
    const port = config.inspect<number | null>('port')?.globalValue ?? null
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file')
    const project = await openProject(folder.uri.fsPath, {
      cliPath,
      port,
      workspaceRoots: folders.map((f) => f.uri.fsPath),
      signal,
    })
    return { key: folder.uri.toString(), folder, project, folderReal: realpathSync(folder.uri.fsPath) }
  }

  async selectFolder() {
    const ws = this.snapshot()
    const gate = chooseFolder({ ...ws, pinned: undefined, active: undefined, current: undefined })
    if (gate.kind === 'empty' || gate.kind === 'untrusted' || (gate.kind === 'unsupported' && ws.remoteName)) {
      void vscode.window.showInformationMessage(gate.message)
      return
    }
    const items = folderChoices(ws)
    if (!items.length) return
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Glasspipe：选择工作区文件夹',
      placeHolder: '选择要显示项目地图的文件夹',
    })
    if (!picked) return
    this.pinned = picked.uri
    await this.context.workspaceState.update('glasspipe.pinnedFolder', picked.uri)
    this.sync(true)
  }

  /** `glasspipe.open`: opens the verified loopback URL for the current folder in the browser. */
  async openInBrowser() {
    if (this.current) return this.openUrl(this.current.project.url)
    const selection = chooseFolder(this.snapshot())
    if (selection.kind === 'ambiguous') return this.selectFolder()
    if (selection.kind !== 'ready') {
      void vscode.window.showWarningMessage(selection.message)
      return
    }
    try {
      const bound = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Glasspipe：正在打开项目地图…' },
        () => this.resolve(selection.folder),
      )
      await this.openUrl(bound.project.url)
    } catch (error) {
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
