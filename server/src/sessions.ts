import { isInside } from './paths.js';
import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { classifyCommand as macroKind, classifySimple, commandWords, parseShell } from './shell.js';
import type { LiveActionKind, MacroPhaseKind } from './types.js';

/**
 * Reads recent tool calls from local Claude Code and Codex session logs (JSONL).
 *
 * Only files changed in the last 30 minutes are considered, at most the newest 6, and only
 * the last 96 KB of each is read. Parsed results are cached per file until its size or
 * mtime changes. Everything is fail-soft: unreadable files and malformed lines are skipped.
 */

export const SESSION_WINDOW_MS = 30 * 60 * 1000;
export const LIVE_WINDOW_MS = 90_000;
const MAX_SESSION_FILES = 6;
const TAIL_BYTES = 96 * 1024;
/** Codex puts its whole system prompt in the first line, so the header can be large. */
const HEAD_BYTES = 256 * 1024;
const CODEX_DAY_DIRS = 14;
const SUMMARY_MAX = 140;
const MAX_FILES_PER_EVENT = 12;
const MAX_COMMAND_CANDIDATES = 30;

/** A tool call without is_live, which depends on when it is read. */
export interface SessionEvent {
  id: string;
  agent: string;
  action: LiveActionKind;
  tool: string;
  summary: string;
  files: string[];
  timestamp: string;
  /**
   * Internal: macro kind of the full shell command (commands only), classified before the
   * summary is redacted and cut. Kept out of live_activity; only session runs read it.
   */
  kind?: MacroPhaseKind;
}

interface Candidate {
  file: string;
  agent: 'claude' | 'codex';
  size: number;
  mtimeMs: number;
  /** Codex session cwd from the header line. */
  cwd?: string;
}

interface ParsedFile {
  size: number;
  mtimeMs: number;
  rootsKey: string;
  events: SessionEvent[];
}

// ---------------------------------------------------------------------------
// Redaction and summaries
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
  [/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1***@'],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})/g, '***'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '***'],
  [/\b(xox[abprs]-[A-Za-z0-9-]{10,})/g, '***'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '***'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '***'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '***'],
  [/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '$1***'],
  [/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, '$1=***'],
  [/(--?(?:token|password|passwd|secret|api[-_]?key|access[-_]?key|auth)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1***'],
  [/(["']?(?:api[_-]?key|token|secret|password|passwd|authorization|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1***'],
  [/\b[A-Fa-f0-9]{48,}\b/g, '***'],
  [/\b[A-Za-z0-9+/_-]{64,}={0,2}/g, '***'],
];

/** Replaces likely secrets with "***". Exported for tests. */
export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

function clip(text: string, max = SUMMARY_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join('')}…`;
}

function fileList(files: string[], fallback: string | undefined): string {
  if (files.length === 0) return fallback ? `${path.basename(fallback)}（仓库外）` : '';
  return files.length === 1 ? files[0] : `${files[0]} 等 ${files.length} 个文件`;
}

/**
 * Drops leading `cd <dir> &&` and `set -e` so the summary starts at the real command. A
 * multi-line script keeps its other lines (joined with " ; "), so the summary does not
 * pretend the first line was all that ran; clip() then cuts it to SUMMARY_MAX.
 */
function commandForSummary(cmd: string): string {
  const lines: string[] = [];
  for (const line of stripHeredocs(cmd).split('\n')) {
    const rest = line
      .replace(/^\s*(?:(?:set\s+-[a-z]+|cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+))\s*(?:&&|;|$)\s*)+/, '')
      .trim();
    if (rest) lines.push(rest);
  }
  return lines.length ? lines.join(' ; ') : cmd.trim();
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Repo-relative path for an absolute path inside one of the roots, else null. */
function toRepoPath(abs: string, roots: string[]): string | null {
  const root = roots.filter((r) => isInside(abs, r)).sort((a, b) => b.length - a.length)[0];
  if (!root) return null;
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (!rel || rel === '.git' || rel.startsWith('.git/') || rel.startsWith('..')) return null;
  return rel;
}

type Owns = (abs: string) => boolean;

/**
 * True for an absolute path that belongs to `roots` rather than to a foreign registered
 * project nested deeper inside them (longest directory-segment match wins).
 */
function ownershipOf(roots: string[], foreignRoots: string[]): Owns {
  const own = roots.map((r) => path.resolve(r));
  const foreign = foreignRoots.map((r) => path.resolve(r)).filter((f) => !own.includes(f));
  if (!foreign.length) return () => true;
  return (abs) => {
    const p = path.resolve(abs);
    const mine = own.filter((r) => isInside(p, r)).reduce((n, r) => Math.max(n, r.length), -1);
    if (mine < 0) return true;
    return !foreign.some((f) => f.length > mine && isInside(p, f));
  };
}

function rootFor(abs: string, roots: string[]): string | null {
  return roots.filter((r) => isInside(abs, r)).sort((a, b) => b.length - a.length)[0] ?? null;
}

function resolveAgainst(p: string, base: string | null): string | null {
  const cleaned = p.replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned.includes('\0')) return null;
  if (cleaned.startsWith('~/')) return path.join(os.homedir(), cleaned.slice(2));
  if (path.isAbsolute(cleaned)) return path.normalize(cleaned);
  return base ? path.resolve(base, cleaned) : null;
}

/** Directory a shell command effectively runs in, following its last `cd`. */
function effectiveCwd(cmd: string, cwd: string | null): string | null {
  let dir = cwd;
  const re = /(?:^|&&|;|\n|\|\|)\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  for (const m of cmd.matchAll(re)) {
    const target = m[1] ?? m[2] ?? m[3];
    const next = resolveAgainst(target, dir);
    if (next) dir = next;
  }
  return dir;
}

const CD_SEGMENT = /(^|&&|;|\n|\|\|)\s*cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)/g;
/** Paths inside these folders are tooling noise, not project files. */
const NOISE_SEGMENTS = /(^|\/)(node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache)(\/|$)/;

/**
 * Removes heredoc bodies (`<<'EOF' ... EOF`), which are script text, not file references.
 * Only the body lines go: the rest of the line that opens the heredoc (`| npm test`,
 * `> src/out.ts`) stays.
 */
function stripHeredocs(cmd: string): string {
  return cmd.replace(/(<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/g, '$1');
}

/**
 * `<rev>:<path>` as used by `git show HEAD:web/src/App.tsx`, `git show aa35ba2:server/x.ts`,
 * `git diff main:a.ts origin/dev:a.ts`: returns the path part. Revisions are a hex sha, HEAD /
 * FETCH_HEAD / ORIG_HEAD with ~N / ^N suffixes, `@{…}` forms, or a ref name. URLs, Windows
 * drive letters and `host:path` with a dot in the host are left alone.
 */
export function stripGitRef(token: string): string {
  const m = /^([^:\s]+):(.+)$/.exec(token);
  if (!m) return token;
  const [, rev, rest] = m;
  if (rest.startsWith('//') || /^[A-Za-z]$/.test(rev)) return token;
  // `Makefile:12`, `src/a.ts:3:7` (line numbers) and `localhost:3100/...` (ports) are not revisions.
  if (/^\d+([:/]|$)/.test(rest) || rev === 'localhost') return token;
  const sha = /^[0-9a-f]{4,40}([~^]\d*)*$/i.test(rev);
  // HEAD-like names, and bare reflog / upstream forms: @{1}, @{u}, @{-1}, @{upstream}.
  const head = /^((HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|@)([~^]\d*|@\{[^}]*\})*|@\{[^}]*\}([~^]\d*)*)$/.test(rev);
  const ref = /^(?![./])[A-Za-z0-9._/-]+([~^]\d*|@\{[^}]*\})*$/.test(rev) && !rev.includes('.') && !rev.endsWith('/');
  return sha || head || ref ? rest : token;
}

/** Tokens in a shell command that look like file paths. `cd` targets are not touched files. */
export function pathTokens(cmd: string): string[] {
  const out = new Set<string>();
  for (let token of stripHeredocs(cmd).replace(CD_SEGMENT, '$1').split(/[\s;|&<>()`]+/)) {
    token = token.replace(/^["']+|["',]+$/g, '');
    if (token.startsWith('-')) {
      const eq = token.indexOf('=');
      if (eq < 0) continue;
      token = token.slice(eq + 1);
    }
    if (!token || token.includes('://') || token.includes('$') || token.includes('*')) continue;
    token = stripGitRef(token);
    if (!token) continue;
    if (token.includes('/') || /\.[A-Za-z0-9]{1,10}$/.test(token)) out.add(token);
    if (out.size >= MAX_COMMAND_CANDIDATES) break;
  }
  return [...out];
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Paths from patch headers: `*** Update File:`, `*** Add File:`, `*** Delete File:`, `*** Move to:`. */
function patchFiles(patch: string): { files: string[]; onlyAdds: boolean } {
  const files: string[] = [];
  let onlyAdds = true;
  for (const m of patch.matchAll(/^\*\*\* (Update|Add|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    if (m[1] && m[1] !== 'Add') onlyAdds = false;
    files.push((m[2] ?? m[3]).trim());
  }
  return { files, onlyAdds: onlyAdds && files.length > 0 };
}

/**
 * Live action of a shell command, from the macro kind of the whole line: only a line that
 * just reads is a read or search; any write, build, test or other command in it makes it
 * an edit or a command. `cat > f` is an edit, `cat a && npm test` a command.
 */
function classifyCommand(cmd: string, kind: MacroPhaseKind): LiveActionKind {
  if (kind === 'implement') return 'edit';
  if (kind !== 'explore') return 'command';
  // The first command that reads (`cd x && cat a` -> cat), not a set-up step before it.
  const first = parseShell(cmd).find((c) => classifySimple(c) === 'explore');
  const exe = path.basename(commandWords(first?.words ?? [])[0] ?? '');
  if (['rg', 'grep', 'ag', 'ack', 'find', 'fd', 'git-grep'].includes(exe)) return 'search';
  if (['cat', 'sed', 'head', 'tail', 'nl', 'less', 'more', 'bat', 'wc', 'ls', 'tree', 'stat', 'file'].includes(exe)) return 'read';
  return 'command';
}

// ---------------------------------------------------------------------------
// Tool call -> event
// ---------------------------------------------------------------------------

interface Described {
  action: LiveActionKind;
  /** Macro kind of a full shell command; omitted for tool calls. */
  kind?: MacroPhaseKind;
  /** Paths named directly by the tool; kept even if they no longer exist. */
  explicit: string[];
  /** Paths guessed from a command line; kept only if they exist. */
  guessed: string[];
  /** Directory relative paths resolve against. */
  base: string | null;
  label: (files: string[]) => string;
}

const CLAUDE_NOISE = new Set([
  'TodoWrite',
  'ToolSearch',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'TaskOutput',
  'TaskStop',
  'EnterPlanMode',
  'ExitPlanMode',
]);

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function describeCommand(cmd: string, cwd: string | null): Described {
  const patch = cmd.includes('*** Begin Patch') ? patchFiles(cmd) : null;
  if (patch && patch.files.length > 0) {
    return {
      action: patch.onlyAdds ? 'write' : 'edit',
      explicit: patch.files,
      guessed: [],
      base: effectiveCwd(cmd, cwd),
      label: (f) => `${patch.onlyAdds ? '写入' : '编辑'} ${fileList(f, patch.files[0])}`,
    };
  }
  // Classified once from the full, unredacted command; only the kind leaves this function.
  const kind = macroKind(cmd);
  return {
    action: classifyCommand(cmd, kind),
    kind,
    explicit: [],
    guessed: pathTokens(cmd),
    base: effectiveCwd(cmd, cwd),
    label: () => `执行 ${commandForSummary(cmd)}`,
  };
}

function describeClaude(tool: string, input: Record<string, unknown>, cwd: string | null): Described | null {
  if (CLAUDE_NOISE.has(tool)) return null;
  const filePath = str(input.file_path) ?? str(input.notebook_path);
  switch (tool) {
    case 'Read':
      return { action: 'read', explicit: filePath ? [filePath] : [], guessed: [], base: cwd, label: (f) => `读取 ${fileList(f, filePath)}` };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { action: 'edit', explicit: filePath ? [filePath] : [], guessed: [], base: cwd, label: (f) => `编辑 ${fileList(f, filePath)}` };
    case 'Write':
      return { action: 'write', explicit: filePath ? [filePath] : [], guessed: [], base: cwd, label: (f) => `写入 ${fileList(f, filePath)}` };
    case 'Grep':
    case 'Glob': {
      const where = str(input.path);
      const pattern = str(input.pattern) ?? '';
      return {
        action: 'search',
        explicit: where ? [where] : [],
        guessed: [],
        base: cwd,
        label: (f) => `${tool === 'Glob' ? '查找' : '搜索'} "${pattern}"${f.length ? ` 于 ${f[0]}` : ''}`,
      };
    }
    case 'LS':
      return { action: 'read', explicit: str(input.path) ? [str(input.path)!] : [], guessed: [], base: cwd, label: (f) => `列出 ${fileList(f, str(input.path))}` };
    case 'Bash': {
      const cmd = str(input.command);
      return cmd ? describeCommand(cmd, cwd) : null;
    }
    default:
      return { action: 'other', explicit: [], guessed: [], base: cwd, label: () => `调用 ${tool}` };
  }
}

function codexCommand(args: Record<string, unknown>): string | undefined {
  const c = args.cmd ?? args.command;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) {
    // ["bash", "-lc", "<script>"] -> the script
    const i = c.findIndex((x) => x === '-lc' || x === '-c');
    return i >= 0 && c[i + 1] ? c[i + 1] : c.join(' ');
  }
  return undefined;
}

function describeCodex(tool: string, args: Record<string, unknown>, rawInput: string, cwd: string | null): Described | null {
  const workdir = resolveAgainst(str(args.workdir) ?? '', cwd) ?? cwd;
  switch (tool) {
    case 'exec_command':
    case 'shell':
    case 'local_shell':
    case 'container.exec': {
      const cmd = codexCommand(args);
      return cmd ? describeCommand(cmd, workdir) : null;
    }
    case 'apply_patch': {
      const patch = str(args.input) ?? str(args.patch) ?? rawInput;
      const { files, onlyAdds } = patchFiles(patch);
      return {
        action: onlyAdds ? 'write' : 'edit',
        explicit: files,
        guessed: [],
        base: workdir,
        label: (f) => `${onlyAdds ? '写入' : '编辑'} ${fileList(f, files[0])}`,
      };
    }
    case 'read_file':
    case 'view_image':
    case 'list_dir': {
      const p = str(args.path) ?? str(args.file_path);
      return { action: 'read', explicit: p ? [p] : [], guessed: [], base: workdir, label: (f) => `读取 ${fileList(f, p)}` };
    }
    case 'write_stdin':
    case 'update_plan':
      return null;
    default:
      return { action: 'other', explicit: [], guessed: [], base: workdir, label: () => `调用 ${tool}` };
  }
}

async function toEvent(
  id: string,
  agent: string,
  tool: string,
  timestamp: string,
  d: Described,
  roots: string[],
  owns: Owns = () => true,
): Promise<SessionEvent | null> {
  const files = new Set<string>();
  let foreign = 0;
  for (const p of d.explicit) {
    const abs = resolveAgainst(p, d.base);
    if (abs && !owns(abs)) {
      foreign++;
      continue;
    }
    const rel = abs && toRepoPath(abs, roots);
    if (rel) files.add(rel);
  }
  // Every named file belongs to a separately registered nested project: the event is theirs.
  if (foreign > 0 && files.size === 0) return null;
  for (const p of d.guessed) {
    if (files.size >= MAX_FILES_PER_EVENT) break;
    const abs = resolveAgainst(p, d.base);
    if (!abs || !rootFor(abs, roots) || !owns(abs)) continue;
    const rel = toRepoPath(abs, roots);
    if (rel && !NOISE_SEGMENTS.test(rel) && !files.has(rel) && (await exists(abs))) files.add(rel);
  }
  const list = [...files].slice(0, MAX_FILES_PER_EVENT);
  return { id, agent, action: d.action, tool, summary: clip(redact(d.label(list))), files: list, timestamp, ...(d.kind ? { kind: d.kind } : {}) };
}

// ---------------------------------------------------------------------------
// File parsing
// ---------------------------------------------------------------------------

async function readRange(file: string, start: number, length: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(length), 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Complete JSON lines from the last TAIL_BYTES of a file. */
async function tailLines(file: string, size: number): Promise<string[]> {
  const start = Math.max(0, size - TAIL_BYTES);
  const lines = (await readRange(file, start, size - start)).toString('utf8').split('\n');
  if (start > 0) lines.shift(); // first line is cut off
  return lines.filter((l) => l.trim());
}

function parseJson(line: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(line);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null; // partial line still being written, or not JSON
  }
}

async function parseClaude(file: string, size: number, roots: string[], owns: Owns): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  for (const line of await tailLines(file, size)) {
    const j = parseJson(line);
    if (!j || j.type !== 'assistant') continue;
    const message = j.message as { content?: unknown } | undefined;
    const ts = typeof j.timestamp === 'string' ? j.timestamp : null;
    if (!ts || Number.isNaN(Date.parse(ts)) || !Array.isArray(message?.content)) continue;
    const cwd = typeof j.cwd === 'string' ? j.cwd : null;
    // Claude's folder name flattens every non [A-Za-z0-9-] character, so two different roots
    // can share one folder: the event's own cwd must lie inside one of this project's roots,
    // and no separately registered project may be a longer (closer) match for it.
    if (cwd && path.isAbsolute(cwd)) {
      const abs = path.resolve(cwd);
      if (!roots.some((r) => isInside(abs, r))) continue;
      if (!owns(abs)) continue;
    }
    for (const c of message.content as Array<Record<string, unknown>>) {
      if (c?.type !== 'tool_use' || typeof c.name !== 'string') continue;
      const d = describeClaude(c.name, (c.input as Record<string, unknown>) ?? {}, cwd);
      if (!d) continue;
      const id = `claude:${typeof c.id === 'string' ? c.id : `${path.basename(file)}:${ts}:${c.name}`}`;
      const ev = await toEvent(id, 'claude', c.name, new Date(ts).toISOString(), d, roots, owns);
      if (ev) events.push(ev);
    }
  }
  return events;
}

async function parseCodex(file: string, size: number, cwd: string, roots: string[], owns: Owns): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  for (const line of await tailLines(file, size)) {
    const j = parseJson(line);
    if (!j || j.type !== 'response_item') continue;
    const p = j.payload as Record<string, unknown> | undefined;
    const ts = typeof j.timestamp === 'string' ? j.timestamp : null;
    if (!p || !ts || Number.isNaN(Date.parse(ts))) continue;
    if ((p.type !== 'function_call' && p.type !== 'custom_tool_call') || typeof p.name !== 'string') continue;
    const raw = typeof p.arguments === 'string' ? p.arguments : typeof p.input === 'string' ? p.input : '';
    const args = (p.type === 'function_call' && parseJson(raw)) || {};
    const d = describeCodex(p.name, args, raw, cwd);
    if (!d) continue;
    const callId = str(p.call_id) ?? str(p.id) ?? `${path.basename(file)}:${ts}:${p.name}`;
    const ev = await toEvent(`codex:${callId}`, 'codex', p.name, new Date(ts).toISOString(), d, roots, owns);
    if (ev) events.push(ev);
  }
  return events;
}

/** cwd from a Codex `session_meta` header line, or null. */
async function codexSessionCwd(file: string): Promise<string | null> {
  const head = (await readRange(file, 0, HEAD_BYTES)).toString('utf8');
  const nl = head.indexOf('\n');
  const j = nl >= 0 ? parseJson(head.slice(0, nl)) : null;
  if (j) {
    if (j.type !== 'session_meta') return null;
    const cwd = (j.payload as Record<string, unknown> | undefined)?.cwd;
    return typeof cwd === 'string' ? cwd : null;
  }
  // Header longer than HEAD_BYTES: pull cwd out of the partial line.
  if (!head.startsWith('{"') || !head.includes('"session_meta"')) return null;
  const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/** Claude stores sessions in ~/.claude/projects/<path with every non [A-Za-z0-9-] char as "-">. */
function claudeDirNames(root: string): string[] {
  return [...new Set([root.replace(/[^a-zA-Z0-9_-]/g, '-'), root.replace(/[^a-zA-Z0-9-]/g, '-')])];
}

async function statCandidate(
  file: string,
  agent: Candidate['agent'],
  cutoff: number,
): Promise<Candidate | null> {
  try {
    const st = await stat(file);
    return st.isFile() && st.mtimeMs >= cutoff ? { file, agent, size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

export class SessionReader {
  private readonly parsed = new Map<string, ParsedFile>();
  private readonly codexCwd = new Map<string, string | null>();

  constructor(
    private readonly claudeDir = process.env.PIPELINE_CLAUDE_DIR || path.join(os.homedir(), '.claude', 'projects'),
    private readonly codexDir = process.env.PIPELINE_CODEX_DIR || path.join(os.homedir(), '.codex', 'sessions'),
  ) {}

  /**
   * Tool calls from sessions working in any of `roots` (project dir and worktrees, raw
   * and real paths), newest first, limited to the last 30 minutes. Never throws.
   */
  async collect(roots: string[], now = Date.now(), foreignRoots: string[] = []): Promise<SessionEvent[]> {
    try {
      const cutoff = now - SESSION_WINDOW_MS;
      const owns = ownershipOf(roots, foreignRoots);
      const [claude, codex] = await Promise.all([this.claudeCandidates(roots, cutoff), this.codexCandidates(roots, cutoff, owns)]);
      const chosen = [...claude, ...codex].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SESSION_FILES);
      const rootsKey = `${roots.join('\n')}\0${foreignRoots.join('\n')}`;

      const perFile = await Promise.all(
        chosen.map(async (c) => {
          const cached = this.parsed.get(c.file);
          if (cached && cached.size === c.size && cached.mtimeMs === c.mtimeMs && cached.rootsKey === rootsKey) {
            return cached.events;
          }
          try {
            const events =
              c.agent === 'claude' ? await parseClaude(c.file, c.size, roots, owns) : await parseCodex(c.file, c.size, c.cwd!, roots, owns);
            this.parsed.set(c.file, { size: c.size, mtimeMs: c.mtimeMs, rootsKey, events });
            return events;
          } catch {
            return [];
          }
        }),
      );
      const keep = new Set(chosen.map((c) => c.file));
      for (const f of this.parsed.keys()) if (!keep.has(f)) this.parsed.delete(f);

      const byId = new Map<string, SessionEvent>();
      for (const e of perFile.flat()) if (Date.parse(e.timestamp) >= cutoff) byId.set(e.id, e);
      return [...byId.values()].sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
    } catch {
      return [];
    }
  }

  private async claudeCandidates(roots: string[], cutoff: number): Promise<Candidate[]> {
    const dirs = [...new Set(roots.flatMap(claudeDirNames))].map((n) => path.join(this.claudeDir, n));
    const found = await Promise.all(
      dirs.map(async (dir) => {
        const names = (await listDir(dir)).filter((n) => n.endsWith('.jsonl'));
        return Promise.all(names.map((n) => statCandidate(path.join(dir, n), 'claude', cutoff)));
      }),
    );
    return found.flat().filter((c): c is Candidate => c !== null);
  }

  /** Rollout files at the top level or under YYYY/MM/DD (newest 14 day folders). */
  private async rolloutFiles(): Promise<string[]> {
    const base = this.codexDir;
    const top = await listDir(base);
    const files = top.filter((n) => n.startsWith('rollout-') && n.endsWith('.jsonl')).map((n) => path.join(base, n));
    const dayDirs: string[] = [];
    for (const y of top.filter((n) => /^\d{4}$/.test(n))) {
      for (const m of (await listDir(path.join(base, y))).filter((n) => /^\d{2}$/.test(n))) {
        for (const d of (await listDir(path.join(base, y, m))).filter((n) => /^\d{2}$/.test(n))) {
          dayDirs.push(path.join(base, y, m, d));
        }
      }
    }
    dayDirs.sort().reverse();
    for (const dir of dayDirs.slice(0, CODEX_DAY_DIRS)) {
      for (const n of await listDir(dir)) {
        if (n.startsWith('rollout-') && n.endsWith('.jsonl')) files.push(path.join(dir, n));
      }
    }
    return files;
  }

  private async codexCandidates(roots: string[], cutoff: number, owns: Owns): Promise<Candidate[]> {
    const files = await this.rolloutFiles();
    const seen = new Set(files);
    for (const f of this.codexCwd.keys()) if (!seen.has(f)) this.codexCwd.delete(f);

    const recent = (await Promise.all(files.map((f) => statCandidate(f, 'codex', cutoff)))).filter(
      (c): c is Candidate => c !== null,
    );
    const out: Candidate[] = [];
    for (const c of recent) {
      if (!this.codexCwd.has(c.file)) {
        this.codexCwd.set(c.file, await codexSessionCwd(c.file).catch(() => null));
      }
      const cwd = this.codexCwd.get(c.file);
      if (cwd && roots.some((r) => isInside(path.resolve(cwd), r)) && owns(path.resolve(cwd))) out.push({ ...c, cwd });
    }
    return out;
  }
}
