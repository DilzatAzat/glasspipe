/**
 * Folder selection and trust/remote boundary (docs/CONTRACT.md §7.4.2).
 * Pure: the extension feeds in a snapshot of VS Code state, so tests run without VS Code.
 */

export interface FolderLike {
  readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }
  readonly name: string
}

export interface WorkspaceSnapshot<F extends FolderLike = FolderLike> {
  trusted: boolean
  /** `vscode.env.remoteName` (SSH, WSL, Dev Containers, Codespaces …). */
  remoteName?: string
  folders: readonly F[]
  /** Folder explicitly chosen with `glasspipe.selectFolder` (uri string). */
  pinned?: string
  /** Folder that owns the active text editor (uri string). */
  active?: string
  /** Folder the view is currently bound to (uri string). */
  current?: string
}

export type Selection<F extends FolderLike = FolderLike> =
  | { kind: 'ready'; folder: F; reason: 'single' | 'pinned' | 'active' | 'current' }
  | { kind: 'empty' | 'untrusted' | 'unsupported' | 'ambiguous'; message: string; canSelectFolder?: boolean }

export const messages = {
  empty: '请先打开一个本机文件夹，Glasspipe 会显示它的项目地图。',
  untrusted: '当前工作区未受信任。信任此工作区后，Glasspipe 才会运行本机 glasspipe 命令。',
  remote: '暂不支持远程工作区。请在本机打开文件夹，或在远程环境中运行 glasspipe 后用浏览器访问。',
  virtual: '暂不支持虚拟文件夹，Glasspipe 只读取本机磁盘上的项目。',
  ambiguous: '当前窗口有多个文件夹。请选择要查看的文件夹，或打开其中的文件。',
}

const key = (f: FolderLike) => f.uri.toString()
export const isLocal = (f: FolderLike) => f.uri.scheme === 'file'

export function chooseFolder<F extends FolderLike>(ws: WorkspaceSnapshot<F>): Selection<F> {
  if (!ws.folders.length) return { kind: 'empty', message: messages.empty }
  // Never pass remote paths to the local CLI or connect to the wrong localhost.
  if (ws.remoteName) return { kind: 'unsupported', message: messages.remote }
  if (!ws.trusted) return { kind: 'untrusted', message: messages.untrusted }
  const multi = ws.folders.length > 1
  const pick = (uri: string | undefined) => (uri ? ws.folders.find((f) => key(f) === uri) : undefined)
  const ready = (folder: F, reason: 'single' | 'pinned' | 'active' | 'current'): Selection<F> =>
    isLocal(folder)
      ? { kind: 'ready', folder, reason }
      : { kind: 'unsupported', message: messages.virtual, canSelectFolder: multi }

  if (!multi) return ready(ws.folders[0], 'single')
  if (!ws.folders.some(isLocal)) return { kind: 'unsupported', message: messages.virtual }
  const pinned = pick(ws.pinned)
  if (pinned) return ready(pinned, 'pinned')
  const active = pick(ws.active)
  if (active && isLocal(active)) return ready(active, 'active')
  // Focus moved to a panel or an untitled file: keep the folder the user was looking at.
  const current = pick(ws.current)
  if (current && isLocal(current)) return ready(current, 'current')
  return { kind: 'ambiguous', message: messages.ambiguous, canSelectFolder: true }
}

/** Items for the QuickPick: local folders only, plus a way back to following the editor. */
export function folderChoices<F extends FolderLike>(ws: WorkspaceSnapshot<F>) {
  const items: Array<{ label: string; description?: string; uri?: string; picked?: boolean }> = ws.folders
    .filter(isLocal)
    .map((f) => ({ label: f.name, description: f.uri.fsPath, uri: key(f), picked: key(f) === ws.pinned }))
  if (ws.folders.length > 1) items.push({ label: '跟随活动编辑器', description: '按当前打开的文件自动切换' })
  return items
}
