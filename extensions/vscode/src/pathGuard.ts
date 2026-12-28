import { realpathSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * Validates an `openSource` request before the editor touches the disk.
 * Mirrors server/src/files.ts (segments + isSensitiveName + realpath containment),
 * kept independent so a compromised webview cannot rely on the daemon to filter.
 */

const BLOCKED_DIRS = new Set(['.git', 'node_modules'])
const SECRET_NAMES = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.pgpass',
  '.htpasswd',
  'credentials.json',
  'credentials',
  'service-account.json',
])
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks'])
const MAX_PATH = 4096

export class PathRejected extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'PathRejected'
  }
}

export function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase()
  if (BLOCKED_DIRS.has(lower)) return true
  if (lower === '.env' || lower.startsWith('.env.')) return true
  if (SECRET_NAMES.has(lower)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(lower) && !lower.endsWith('.pub')) return true
  return SECRET_EXTENSIONS.has(path.extname(lower))
}

/** Repo-relative segments, or PathRejected. */
export function segments(requested: unknown): string[] {
  if (typeof requested !== 'string' || !requested || requested.length > MAX_PATH)
    throw new PathRejected('路径无效')
  if (requested.includes('\0')) throw new PathRejected('路径包含空字节')
  const normalized = requested.replace(/\\/g, '/')
  if (
    normalized.startsWith('/') ||
    path.isAbsolute(requested) ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.startsWith('~')
  )
    throw new PathRejected('不允许绝对路径')
  const parts = normalized.split('/').filter((p) => p !== '' && p !== '.')
  if (!parts.length) throw new PathRejected('路径为空')
  if (parts.some((p) => p === '..')) throw new PathRejected('不允许 ".." 路径')
  const blocked = parts.find(isSensitiveName)
  if (blocked) throw new PathRejected(`不允许打开 "${blocked}"`)
  return parts
}

export function isInside(child: string, parent: string): boolean {
  if (child === parent) return true
  const base = parent.endsWith(path.sep) ? parent : parent + path.sep
  return child.startsWith(base)
}

/** 1-based line from the webview → 0-based editor line, clamped to the document. */
export function clampLine(line: unknown, lineCount: number): number {
  const last = Math.max(0, Math.floor(lineCount) - 1)
  if (typeof line !== 'number' || !Number.isFinite(line)) return 0
  const zero = Math.trunc(line) - 1
  return Math.min(Math.max(zero, 0), last)
}

export interface GuardedSource {
  /** Canonical absolute file path, strictly inside the bound folder. */
  file: string
  rel: string
  /** 1-based line as requested (validated integer), if any. */
  line?: number
}

/**
 * Resolves `requested` inside `root` (the bound folder). Throws PathRejected when the
 * path is unsafe, missing, not a regular file, or escapes the folder through a symlink.
 */
export function guardSource(root: string, requested: unknown, line?: unknown): GuardedSource {
  const parts = segments(requested)
  let rootReal: string
  try {
    rootReal = realpathSync(root)
  } catch {
    throw new PathRejected('工作区文件夹不可用')
  }
  let real: string
  try {
    real = realpathSync(path.join(rootReal, ...parts))
  } catch {
    throw new PathRejected('文件不存在')
  }
  if (real === rootReal || !isInside(real, rootReal)) throw new PathRejected('路径超出当前工作区')
  const blocked = path.relative(rootReal, real).split(path.sep).filter(Boolean).find(isSensitiveName)
  if (blocked) throw new PathRejected(`不允许打开 "${blocked}"`)
  if (!statSync(real).isFile()) throw new PathRejected('不是普通文件')
  const result: GuardedSource = { file: real, rel: parts.join('/') }
  if (line !== undefined && line !== null) {
    if (typeof line !== 'number' || !Number.isFinite(line)) throw new PathRejected('行号无效')
    result.line = Math.trunc(line)
  }
  return result
}
