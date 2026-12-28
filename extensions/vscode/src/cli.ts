import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isInside } from './pathGuard'

/**
 * Runs the user's installed glasspipe CLI (docs/CONTRACT.md §7.3 / §7.4.2).
 * Only a verified absolute executable outside every workspace folder is ever run,
 * always through execFile with shell: false.
 */

export interface ProjectBinding {
  project_id: string
  project_name: string
  project_dir: string
  url: string
  port: number
  instance_id?: string
  version?: string
}

export type FailureKind = 'missing' | 'invalid' | 'conflict' | 'timeout' | 'protocol' | 'failed'

export class CliFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message)
    this.name = 'CliFailure'
  }
}

export interface CliCommand {
  /** Absolute executable passed to execFile. */
  file: string
  /** Arguments placed before the glasspipe arguments (e.g. the launcher for node). */
  prefix: string[]
  /** Directory added to the child PATH so `#!/usr/bin/env node` finds the same node. */
  binDir: string
}

export interface ResolveOptions {
  /** `glasspipe.cliPath` setting. Empty means search PATH. */
  cliPath?: string
  /** Workspace folder paths. Executables inside them are never run. */
  workspaceRoots: readonly string[]
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Directories searched after PATH (GUI apps on macOS often start with a short PATH). */
  extraDirs?: readonly string[]
}

const missing = () =>
  new CliFailure(
    'missing',
    '未找到 glasspipe 命令。请先运行 npm install -g glasspipe，或在设置 glasspipe.cliPath 中填写 CLI 的绝对路径。',
  )

function canonical(p: string) {
  try {
    return realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

function insideWorkspace(file: string, roots: readonly string[]) {
  const real = canonical(file)
  return roots.some((root) => {
    const r = canonical(root)
    return isInside(real, r) || isInside(path.resolve(file), path.resolve(root))
  })
}

function isExecutableFile(file: string, platform: NodeJS.Platform) {
  try {
    if (!statSync(file).isFile()) return false
    if (platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function defaultExtraDirs(platform: NodeJS.Platform) {
  if (platform === 'win32') return []
  const home = os.homedir()
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local/bin'),
    path.join(home, '.npm-global/bin'),
    path.join(home, '.volta/bin'),
  ]
}

function searchDirs(opts: ResolveOptions, platform: NodeJS.Platform) {
  const env = opts.env ?? process.env
  const raw = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':')
  const dirs = [...raw, ...(opts.extraDirs ?? defaultExtraDirs(platform))]
  const seen = new Set<string>()
  return dirs.filter((d) => {
    // Relative PATH entries ("", ".", "node_modules/.bin") resolve against the workspace.
    if (!d || !path.isAbsolute(d) || d.includes('\0') || seen.has(d)) return false
    seen.add(d)
    return !insideWorkspace(d, opts.workspaceRoots)
  })
}

function findOnPath(names: string[], opts: ResolveOptions, platform: NodeJS.Platform) {
  for (const dir of searchDirs(opts, platform))
    for (const name of names) {
      const file = path.join(dir, name)
      if (isExecutableFile(file, platform) && !insideWorkspace(file, opts.workspaceRoots)) return file
    }
  return undefined
}

/** `.mjs`/`.js` launchers and Windows npm shims run through an absolute node binary. */
function viaNode(launcher: string, opts: ResolveOptions, platform: NodeJS.Platform): CliCommand {
  const name = platform === 'win32' ? 'node.exe' : 'node'
  const sibling = path.join(path.dirname(launcher), name)
  const node = isExecutableFile(sibling, platform) ? sibling : findOnPath([name], opts, platform)
  if (!node) throw missing()
  return { file: node, prefix: [launcher], binDir: path.dirname(node) }
}

function commandFor(file: string, opts: ResolveOptions, platform: NodeJS.Platform): CliCommand {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.mjs' || ext === '.js') return viaNode(file, opts, platform)
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat' || ext === '.ps1')) {
    // npm's global shim; .cmd cannot run without a shell, so call its launcher directly.
    const launcher = path.join(path.dirname(file), 'node_modules', 'glasspipe', 'bin', 'glasspipe.mjs')
    if (!isExecutableFile(launcher, platform) || insideWorkspace(launcher, opts.workspaceRoots)) throw missing()
    return viaNode(launcher, opts, platform)
  }
  return { file, prefix: [], binDir: path.dirname(file) }
}

export function resolveCli(opts: ResolveOptions): CliCommand {
  const platform = opts.platform ?? process.platform
  const configured = opts.cliPath?.trim()
  if (configured) {
    if (configured.includes('\0') || !path.isAbsolute(configured) || /^~/.test(configured))
      throw new CliFailure('invalid', 'glasspipe.cliPath 必须是 CLI 可执行文件的绝对路径。')
    if (insideWorkspace(configured, opts.workspaceRoots))
      throw new CliFailure('invalid', '出于安全考虑，不会运行工作区内的 glasspipe 脚本，请改用全局安装的 CLI。')
    if (!isExecutableFile(configured, platform))
      throw new CliFailure('missing', `glasspipe.cliPath 指向的文件不存在或不可执行：${configured}`)
    return commandFor(configured, opts, platform)
  }
  const names = platform === 'win32' ? ['glasspipe.exe', 'glasspipe.cmd'] : ['glasspipe']
  const found = findOnPath(names, opts, platform)
  if (!found) throw missing()
  return commandFor(found, opts, platform)
}

export function cliArgs(folder: string, port?: number | null) {
  return ['--json', '--no-open', ...(port ? ['--port', String(port)] : []), '--', folder]
}

const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 200 && id.trim() === id && !/[\x00-\x1f\x7f/\\]/.test(id)

/** Parses and checks `glasspipe --json` output against the folder we asked for. */
export function validateResult(stdout: string, folderReal: string, port?: number | null): ProjectBinding {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .at(-1)
  let data: Record<string, unknown>
  try {
    data = JSON.parse(line ?? '')
  } catch {
    throw new CliFailure('protocol', 'glasspipe 返回了无法识别的结果，请升级 CLI 后重试。')
  }
  const fail = () => new CliFailure('protocol', 'glasspipe 返回的项目与当前文件夹不一致，已停止连接。')
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail()
  const { project_id, project_name, project_dir, url } = data
  if (!validId(project_id) || typeof project_name !== 'string' || typeof url !== 'string') throw fail()
  if (project_dir !== folderReal) throw fail()
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/\?project=/.exec(url)
  const actual = match ? Number(match[1]) : NaN
  if (!Number.isInteger(actual) || actual < 1 || actual > 65535 || String(actual) !== match![1]) throw fail()
  if (port && actual !== port) throw fail()
  if (url !== `http://127.0.0.1:${actual}/?project=${encodeURIComponent(project_id)}`) throw fail()
  const binding: ProjectBinding = { project_id, project_name, project_dir, url, port: actual }
  if (typeof data.instance_id === 'string') binding.instance_id = data.instance_id
  if (typeof data.version === 'string') binding.version = data.version
  return binding
}

const exitMessages: Record<number, [FailureKind, string]> = {
  2: ['protocol', 'glasspipe CLI 版本不兼容，请升级到 1.3 或更高版本。'],
  4: ['conflict', '本机端口被其他程序占用或服务实例冲突。可在设置 glasspipe.port 中换一个端口。'],
  5: ['invalid', '项目文件夹不存在或不可访问。'],
  7: ['timeout', '项目服务启动超时或版本不兼容，请稍后重试。'],
}

function firstLine(text: string) {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
  return line ? line.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 300) : ''
}

export interface RunOptions extends ResolveOptions {
  port?: number | null
  timeoutMs?: number
  signal?: AbortSignal
}

/** Registers `folder` with the shared daemon (starting it if needed) and returns the verified binding. */
export function openProject(folder: string, opts: RunOptions): Promise<ProjectBinding> {
  let folderReal: string
  try {
    folderReal = realpathSync(folder)
    if (!statSync(folderReal).isDirectory()) throw new Error()
  } catch {
    return Promise.reject(new CliFailure('invalid', '项目文件夹不存在或不可访问。'))
  }
  let command: CliCommand
  try {
    command = resolveCli(opts)
  } catch (error) {
    return Promise.reject(error)
  }
  const platform = opts.platform ?? process.platform
  const env = { ...(opts.env ?? process.env) }
  const key = platform === 'win32' && env.Path !== undefined && env.PATH === undefined ? 'Path' : 'PATH'
  env[key] = [command.binDir, env[key]].filter(Boolean).join(platform === 'win32' ? ';' : ':')
  const port = opts.port && Number.isInteger(opts.port) && opts.port >= 1 && opts.port <= 65535 ? opts.port : undefined
  return new Promise((resolve, reject) => {
    execFile(
      command.file,
      [...command.prefix, ...cliArgs(folderReal, port)],
      {
        shell: false,
        windowsHide: true,
        cwd: os.homedir(),
        env,
        timeout: opts.timeoutMs ?? 45_000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
        signal: opts.signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const e = error as NodeJS.ErrnoException & { code?: string | number; killed?: boolean }
          if (e.name === 'AbortError') return reject(error)
          if (e.code === 'ENOENT' || e.code === 'EACCES') return reject(missing())
          if (e.killed) return reject(new CliFailure('timeout', '项目服务启动超时，请稍后重试。'))
          const known = typeof e.code === 'number' ? exitMessages[e.code] : undefined
          const detail = firstLine(String(stderr ?? ''))
          if (known) return reject(new CliFailure(known[0], known[1]))
          return reject(new CliFailure('failed', `glasspipe 运行失败${detail ? `：${detail}` : '。'}`))
        }
        try {
          resolve(validateResult(String(stdout), folderReal, port))
        } catch (failure) {
          reject(failure)
        }
      },
    )
  })
}
