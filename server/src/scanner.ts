import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { isSensitiveName } from './files.js';
import type { ColdStartDiscovery, DiscoveredEntry, DiscoveredEntryKind, DiscoveredLiteral } from './types.js';

/**
 * Layer-0 cold-start scanner (docs/CONTRACT.md §4.1). Deterministic, no LLM.
 *
 * Walks at most 400 source files and extracts:
 * - packages (package.json / pyproject.toml / go.mod / Cargo.toml),
 * - entries: HTTP routes, event handlers (Feishu/Lark, webhooks, emitters), CLI commands,
 *   UI pages/modals, package scripts,
 * - error / alert literals with every place they occur.
 */

const MAX_FILES = 400;
const MAX_FILE_BYTES = 256 * 1024;
const TIME_BUDGET_MS = 1_800;
const MAX_ENTRIES = 50;
const MAX_LITERALS = 60;
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs']);
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'coverage',
  '.turbo',
  '.cache',
  'out',
  'vendor',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.pipeline',
]);
/** Folders scanned last: tests and fixtures carry little product signal. */
/** Socket / stream lifecycle events: plumbing, not product entry points. */
const LIFECYCLE_EVENTS = new Set([
  'error', 'close', 'connect', 'connection', 'disconnect', 'open', 'end', 'data', 'drain', 'finish',
  'ping', 'pong', 'timeout', 'ready', 'exit', 'listening', 'upgrade', 'message', 'response', 'request', 'line',
]);
const MAX_SCRIPT_ENTRIES = 6;
const LOW_PRIORITY = /(^|\/)(tests?|__tests__|spec|fixtures?|e2e|examples?|scripts|mocks?)(\/|$)|\.(test|spec)\.[a-z]+$/;

function id(prefix: string, ...parts: string[]): string {
  return `${prefix}_${createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 10)}`;
}

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------

interface SourceFile {
  rel: string;
  abs: string;
}

async function walk(root: string, deadline: number): Promise<SourceFile[]> {
  const preferred: SourceFile[] = [];
  const later: SourceFile[] = [];
  const queue: string[] = [''];
  while (queue.length > 0 && preferred.length + later.length < MAX_FILES * 3 && Date.now() < deadline) {
    const rel = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (isSensitiveName(d.name)) continue;
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) queue.push(childRel);
      } else if (d.isFile() && SOURCE_EXT.has(path.extname(d.name)) && !d.name.endsWith('.d.ts') && !/\.min\.js$/.test(d.name)) {
        (LOW_PRIORITY.test(childRel) ? later : preferred).push({ rel: childRel, abs: path.join(root, childRel) });
      }
    }
  }
  return [...preferred, ...later].slice(0, MAX_FILES);
}

async function readSource(abs: string): Promise<string | null> {
  try {
    const st = await stat(abs);
    if (st.size > MAX_FILE_BYTES) return null;
    const fh = await open(abs, 'r');
    try {
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(st.size), 0, st.size, 0);
      const buf = buffer.subarray(0, bytesRead);
      return buf.includes(0) ? null : buf.toString('utf8');
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

/**
 * 1-based line of `"name":` inside the top-level "scripts" object of a package.json source,
 * or null when it cannot be found (JSON escapes in the key, unusual formatting).
 */
export function scriptLine(source: string, name: string): number | null {
  const scripts = /"scripts"\s*:\s*\{/.exec(source);
  if (!scripts) return null;
  const from = scripts.index + scripts[0].length;
  let depth = 1;
  let end = from;
  let inString = false;
  for (; end < source.length && depth > 0; end++) {
    const c = source[end];
    if (inString) {
      if (c === '\\') end++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  const key = new RegExp(`"${JSON.stringify(name).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:`, 'g');
  key.lastIndex = from;
  const m = key.exec(source);
  if (!m || m.index >= end) return null;
  let line = 1;
  for (let i = 0; i < m.index; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

async function findPackages(root: string, files: SourceFile[]): Promise<Array<{ name: string; path: string; scripts?: Record<string, string>; source?: string }>> {
  const dirs = new Set<string>(['']);
  for (const f of files) {
    const parts = f.rel.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const found: Array<{ name: string; path: string; scripts?: Record<string, string>; source?: string }> = [];
  for (const dir of [...dirs].sort()) {
    const abs = path.join(root, dir);
    try {
      const source = await readFile(path.join(abs, 'package.json'), 'utf8');
      const pkg = JSON.parse(source) as { name?: string; scripts?: Record<string, string> };
      found.push({ name: pkg.name || path.basename(abs), path: dir || '.', ...(pkg.scripts ? { scripts: pkg.scripts, source } : {}) });
      continue;
    } catch {
      // not a node package
    }
    for (const [file, re] of [
      ['pyproject.toml', /^\s*name\s*=\s*["']([^"']+)["']/m],
      ['go.mod', /^module\s+(\S+)/m],
      ['Cargo.toml', /^\s*name\s*=\s*["']([^"']+)["']/m],
    ] as const) {
      try {
        const m = re.exec(await readFile(path.join(abs, file), 'utf8'));
        if (m) {
          found.push({ name: m[1], path: dir || '.' });
          break;
        }
      } catch {
        // absent
      }
    }
  }
  return found.slice(0, 40);
}

function packageFor(rel: string, packages: Array<{ name: string; path: string }>): string | undefined {
  let best: { name: string; path: string } | undefined;
  for (const p of packages) {
    const prefix = p.path === '.' ? '' : `${p.path}/`;
    if ((prefix === '' || rel.startsWith(prefix)) && (!best || p.path.length > best.path.length)) best = p;
  }
  return best?.name;
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

interface EntryRule {
  kind: DiscoveredEntryKind;
  re: RegExp;
  /** `text` is the comment-free source the match came from, for context on nearby lines. */
  label: (m: RegExpExecArray, text: string) => string;
  /** Higher sorts first. */
  weight: number;
}

const STR = `["'\`]([^"'\`\\n]{1,160})["'\`]`;

/** HTTP method compared on the match's line or the line above (`req.method === 'GET'`). */
function methodNear(text: string, index: number): string | null {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const prevStart = lineStart > 0 ? text.lastIndexOf('\n', lineStart - 2) + 1 : lineStart;
  const lineEnd = text.indexOf('\n', index);
  const around = text.slice(prevStart, lineEnd < 0 ? text.length : lineEnd);
  return /\bmethod\s*===?\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/.exec(around)?.[1] ?? null;
}

const ENTRY_RULES: EntryRule[] = [
  // Plain Node http: if (pathname === '/api/x' && req.method === 'GET')
  {
    kind: 'http',
    re: /\bpathname\s*===?\s*["'`](\/[^"'`\n]{0,160})["'`]/g,
    label: (m, text) => `${methodNear(text, m.index) ?? 'HTTP'} ${m[1]}`,
    weight: 10,
  },
  // MCP servers: server.registerTool('upsert_nodes', ...), server.tool('name', ...)
  {
    kind: 'cli',
    re: new RegExp(`(?:\\.registerTool|\\bserver\\.tool)\\(\\s*${STR}`, 'g'),
    label: (m) => `MCP 工具 ${m[1]}`,
    weight: 9,
  },
  // express / koa / fastify / hono / elysia: app.get('/x', ...), router.post("/x")
  {
    kind: 'http',
    re: new RegExp(`\\b(?:app|router|server|api|route|routes|fastify|hono|r)\\s*\\.\\s*(get|post|put|patch|delete|all)\\s*\\(\\s*${STR}`, 'gi'),
    label: (m) => `${m[1].toUpperCase()} ${m[2]}`,
    weight: 10,
  },
  // fastify.route({ method: 'POST', url: '/x' }) — only inside .route(...), so outbound
  // client calls like request({ method: 'GET', path: '/x' }) are not mistaken for routes.
  {
    kind: 'http',
    re: new RegExp(`\\.route\\(\\s*\\{\\s*method\\s*:\\s*["'](GET|POST|PUT|PATCH|DELETE)["']\\s*,\\s*(?:url|path)\\s*:\\s*${STR}`, 'g'),
    label: (m) => `${m[1]} ${m[2]}`,
    weight: 10,
  },
  // Python: @app.get("/x"), @router.post('/x'), @app.route("/x", methods=["POST"])
  {
    kind: 'http',
    re: new RegExp(`@\\w+\\.(get|post|put|patch|delete|route)\\(\\s*${STR}`, 'g'),
    label: (m) => `${m[1] === 'route' ? 'ROUTE' : m[1].toUpperCase()} ${m[2]}`,
    weight: 10,
  },
  // Go: http.HandleFunc("/x"), r.GET("/x"), mux.Handle("/x")
  {
    kind: 'http',
    re: new RegExp(`\\.(HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE)\\(\\s*${STR}`, 'g'),
    label: (m) => `${/^[A-Z]+$/.test(m[1]) ? m[1] : 'ROUTE'} ${m[2]}`,
    weight: 9,
  },
  // Next.js app router: export async function GET(
  {
    kind: 'http',
    re: /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g,
    label: (m) => `${m[1]} (route handler)`,
    weight: 8,
  },
  // Feishu / Lark: register({ 'im.message.receive_v1': ... }), eventDispatcher keys
  {
    kind: 'event',
    re: /["']((?:im|card|contact|approval|calendar|drive|application|vc|task|helpdesk)\.[a-z0-9_.]+_v\d+)["']\s*:/g,
    label: (m) => `飞书事件 ${m[1]}`,
    weight: 10,
  },
  // Card action / interactive callbacks
  {
    kind: 'event',
    re: /["'](card\.action\.trigger|im\.message\.reaction[a-z_.]*)["']/g,
    label: (m) => `飞书事件 ${m[1]}`,
    weight: 9,
  },
  // Generic emitters: bot.on('message'), socket.on("connection"), client.on('interactionCreate')
  {
    kind: 'event',
    re: new RegExp(`\\b(?:bot|client|socket|io|ws|wss|emitter|events|slack|discord|telegraf|app)\\s*\\.\\s*(?:on|once|command|action|event|message)\\s*\\(\\s*${STR}`, 'g'),
    label: (m) => `事件 ${m[1]}`,
    weight: 7,
  },
  // Webhook-ish routes are already caught as http; CLI commands:
  {
    kind: 'cli',
    re: new RegExp(`\\.command\\(\\s*${STR}`, 'g'),
    label: (m) => `命令 ${m[1]}`,
    weight: 8,
  },
  // Python click/typer: @app.command("x") or @cli.command(name="x")
  {
    kind: 'cli',
    re: /@\w+\.command\(\s*(?:name\s*=\s*)?["']([^"']+)["']/g,
    label: (m) => `命令 ${m[1]}`,
    weight: 8,
  },
  // argparse subcommands
  {
    kind: 'cli',
    re: /add_parser\(\s*["']([^"']+)["']/g,
    label: (m) => `命令 ${m[1]}`,
    weight: 7,
  },
  // React Router: <Route path="/x" ... />, { path: '/x', element: ... }
  {
    kind: 'page',
    re: new RegExp(`<Route\\b[^>]*\\bpath\\s*=\\s*${STR}`, 'g'),
    label: (m) => `页面 ${m[1]}`,
    weight: 8,
  },
  {
    kind: 'page',
    re: new RegExp(`\\bpath\\s*:\\s*${STR}\\s*,\\s*(?:element|component|Component|lazy|loader)\\b`, 'g'),
    label: (m) => `页面 ${m[1]}`,
    weight: 8,
  },
];

/** UI components named like pages, modals, drawers and dialogs: `export function UploadModal(`. */
const COMPONENT_RE =
  /export\s+(?:default\s+)?(?:function|const|class)\s+([A-Z][A-Za-z0-9]*(?:Page|Modal|Dialog|Drawer|Screen|View|Panel|Wizard|Sheet))\b/g;

function lineAt(text: string, index: number, starts: number[]): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

interface WeightedEntry extends DiscoveredEntry {
  weight: number;
}

/**
 * Copy of `src` with comments and regex literals replaced by spaces, so examples in comments
 * (`// app.get('/x')`) and pattern definitions are not taken for real entries or messages.
 * Every other character, including each newline, stays at its offset, so line numbers and
 * `lineStarts` of the original apply unchanged. Lines that build a `new RegExp(` are blanked
 * too (rule tables). Python files use `#` comments; the rest use `//` and `/* *\/`.
 */
export function stripComments(src: string, rel: string): string {
  const out = src.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  const python = rel.endsWith('.py');
  let quote: string | null = null; // inside '...', "..." or `...`
  let prev = ''; // last significant code character, to tell a regex `/` from division
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i += 2;
      else {
        // ' and " never span lines; an unterminated one ends at the newline.
        if (c === quote || (c === '\n' && quote !== '`')) quote = null;
        i += 1;
      }
      if (!quote) prev = '"';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      i += 1;
      continue;
    }
    if (python && c === '#') {
      const end = src.indexOf('\n', i);
      blank(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (!python && c === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      blank(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (!python && c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    // A `/` after an operator, opening bracket or line start begins a regex literal.
    if (!python && c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\breturn\s*$/.test(src.slice(Math.max(0, i - 8), i)))) {
      let j = i + 1;
      let inClass = false;
      for (; j < src.length && src[j] !== '\n'; j++) {
        const d = src[j];
        if (d === '\\') j += 1;
        else if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
      }
      if (j < src.length && src[j] === '/') {
        blank(i, j + 1);
        i = j + 1;
        prev = 'x';
        continue;
      }
    }
    if (c === '\n') prev = '';
    else if (!/\s/.test(c)) prev = c;
    i += 1;
  }
  // Rule tables: a line that builds a RegExp describes patterns, not entries.
  let lineStart = 0;
  for (let k = 0; k <= src.length; k++) {
    if (k === src.length || src[k] === '\n') {
      if (src.slice(lineStart, k).includes('new RegExp(')) blank(lineStart, k);
      lineStart = k + 1;
    }
  }
  return out.join('');
}

function extractEntries(rel: string, text: string, starts: number[], pkg: string | undefined): WeightedEntry[] {
  const out: WeightedEntry[] = [];
  const isPageFile = /(^|\/)(pages|app|routes|views|screens)\//.test(rel) && /\.(tsx|jsx)$/.test(rel);
  const lowPriority = LOW_PRIORITY.test(rel);
  for (const rule of ENTRY_RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m; m = rule.re.exec(text)) {
      const label = rule.label(m, text).trim();
      const literal = m[m.length - 1];
      if (rule.kind === 'event' && label.startsWith('事件 ') && LIFECYCLE_EVENTS.has(literal.trim().toLowerCase())) continue;
      out.push({
        id: id('entry', rel, label, String(m.index)),
        kind: rule.kind,
        label,
        ...(pkg ? { package_name: pkg } : {}),
        anchor: { path: rel, line: lineAt(text, m.index, starts), ...(literal ? { text: literal } : {}) },
        weight: rule.weight - (lowPriority ? 5 : 0),
      });
    }
  }
  COMPONENT_RE.lastIndex = 0;
  for (let m = COMPONENT_RE.exec(text); m; m = COMPONENT_RE.exec(text)) {
    out.push({
      id: id('entry', rel, m[1]),
      kind: 'page',
      label: m[1],
      ...(pkg ? { package_name: pkg } : {}),
      anchor: { path: rel, line: lineAt(text, m.index, starts), symbol: m[1] },
      weight: (isPageFile ? 7 : 6) - (lowPriority ? 5 : 0),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Error / alert literals
// ---------------------------------------------------------------------------

const LITERAL_RULES: RegExp[] = [
  // throw new Error('...'), new HttpError(404, '...'), raise ValueError("...")
  new RegExp(`(?:throw\\s+new|raise|new)\\s+(?:[A-Z][A-Za-z]*)?(?:Error|Exception)\\s*\\(\\s*(?:\\d{3}\\s*,\\s*)?${STR}`, 'g'),
  // toast.error('...'), message.warning("..."), notify('...'), alert('...'), reply('...')
  new RegExp(`\\b(?:toast|message|notification|notify|alert|showToast|showError|reply|sendText|replyText)(?:\\.(?:error|warn|warning|info))?\\s*\\(\\s*${STR}`, 'g'),
  // { error: '...' }, { message: '...' }, errorMessage: '...'
  new RegExp(`\\b(?:error|message|errorMessage|errMsg|msg|reason|detail|title)\\s*:\\s*${STR}`, 'g'),
  // const notFoundMessage = '...'  /  FOO_ERROR = "..."
  new RegExp(`\\b(?:const|let|var)?\\s*([A-Za-z_][A-Za-z0-9_]*(?:Message|Msg|Error|ERROR|MESSAGE|MSG|Text|Hint|Tip))\\s*=\\s*${STR}`, 'g'),
  // res.status(404).json({ error: '...' })  -> code captured separately
  // console.error('...') / logger.error("...")
  new RegExp(`\\b(?:console|logger|log)\\.(?:error|warn)\\s*\\(\\s*${STR}`, 'g'),
];
const CODE_NEAR = /\b(?:status|statusCode|code)\s*[:(=]\s*["']?([A-Z][A-Z0-9_]{2,}|[45]\d\d)\b/;
const ERROR_WORDS =
  /失败|错误|无法|不能|不存在|未找到|找不到|超过|超出|过大|无效|非法|拒绝|没有权限|无权限|请先|请重新|请检查|不支持|已存在|重复|异常|超时|过期|禁止|缺少|不正确|\b(?:fail|failed|error|invalid|denied|forbidden|not found|unauthorized|missing|required|exceed|too large|timeout|expired|cannot|can't|unable|unsupported|conflict|already)\b/i;

/** Whether a string looks like a user-facing error / alert rather than a key or path. */
function looksLikeMessage(s: string): boolean {
  const t = s.trim();
  if ((t.match(/\$\{/g) ?? []).length !== (t.match(/\}/g) ?? []).length) return false; // cut-off template
  if (t.length < 4 || t.length > 160) return false;
  if (/^[\w.:/-]+$/.test(t) && !/\s/.test(t) && !/[一-鿿]/.test(t)) return false; // identifiers, paths, keys
  if (/^https?:\/\//.test(t) || /^[./]/.test(t)) return false;
  if (/\$\{/.test(t) && t.replace(/\$\{[^}]*\}/g, '').trim().length < 4) return false;
  return ERROR_WORDS.test(t) || /[一-鿿]/.test(t);
}

interface LiteralAcc {
  message: string;
  code?: string;
  occurrences: Map<string, { path: string; line: number }>;
  score: number;
}

function extractLiterals(rel: string, text: string, starts: number[], acc: Map<string, LiteralAcc>, lowPriority: boolean): void {
  const lines = text.split('\n');
  const record = (message: string, index: number, score: number) => {
    const msg = message.trim();
    if (!looksLikeMessage(msg)) return;
    const line = lineAt(text, index, starts);
    const near = [lines[line - 2], lines[line - 1], lines[line]].filter(Boolean).join(' ');
    const code = CODE_NEAR.exec(near)?.[1];
    const entry: LiteralAcc = acc.get(msg) ?? { message: msg, occurrences: new Map(), score: 0 };
    if (code && !entry.code) entry.code = code;
    entry.occurrences.set(`${rel}:${line}`, { path: rel, line });
    entry.score = Math.max(entry.score, score - (lowPriority ? 3 : 0) + (ERROR_WORDS.test(msg) ? 2 : 0));
    acc.set(msg, entry);
  };
  LITERAL_RULES.forEach((re, ruleIndex) => {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      record(m[m.length - 1], m.index, [6, 5, 3, 4, 2][ruleIndex] ?? 1);
    }
  });
  // Count every other line that repeats a known literal (or references its constant).
  for (const entry of acc.values()) {
    lines.forEach((l, i) => {
      if (l.includes(entry.message)) entry.occurrences.set(`${rel}:${i + 1}`, { path: rel, line: i + 1 });
    });
  }
}

// ---------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------

export async function scanColdStart(projectDir: string): Promise<ColdStartDiscovery> {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const files = await walk(projectDir, deadline);
  const packages = await findPackages(projectDir, files);
  const pkgSummary = packages.map(({ name, path: p }) => ({ name, path: p }));

  const entries: WeightedEntry[] = [];
  const literals = new Map<string, LiteralAcc>();
  let scanned = 0;
  for (const f of files) {
    if (Date.now() > deadline) break;
    const text = await readSource(f.abs);
    if (text === null) continue;
    scanned += 1;
    const starts = lineStarts(text);
    const pkg = packageFor(f.rel, pkgSummary);
    // Same length and newlines as `text`, so `starts` and line numbers still apply.
    const code = stripComments(text, f.rel);
    entries.push(...extractEntries(f.rel, code, starts, pkg));
    extractLiterals(f.rel, code, starts, literals, LOW_PRIORITY.test(f.rel));
  }

  // package.json start/dev/cli-like scripts are entries too (lowest weight, capped).
  let scripts = 0;
  for (const p of packages) {
    for (const [name, cmd] of Object.entries(p.scripts ?? {})) {
      if (scripts >= MAX_SCRIPT_ENTRIES) break;
      if (!/^(start|dev|serve|bot|cli|worker|run|main)(:|$)/.test(name)) continue;
      // Only entries whose line is known; a guessed line would override the real match.
      const line = p.source ? scriptLine(p.source, name) : null;
      if (line === null) continue;
      scripts += 1;
      const rel = p.path === '.' ? 'package.json' : `${p.path}/package.json`;
      entries.push({
        id: id('entry', rel, name),
        kind: 'script',
        label: `npm run ${name}`,
        package_name: p.name,
        anchor: { path: rel, line, text: cmd.slice(0, 160) },
        weight: name === 'start' || name === 'dev' ? 4 : 2,
      });
    }
  }

  const seen = new Set<string>();
  const topEntries = entries
    .sort((a, b) => b.weight - a.weight || a.anchor.path.localeCompare(b.anchor.path) || a.anchor.line - b.anchor.line)
    .filter((e) => {
      const k = `${e.kind}\0${e.label}\0${e.anchor.path}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, MAX_ENTRIES)
    .map(({ weight: _w, ...e }) => e);

  const topLiterals: DiscoveredLiteral[] = [...literals.values()]
    .sort((a, b) => b.score - a.score || b.occurrences.size - a.occurrences.size || a.message.localeCompare(b.message))
    .slice(0, MAX_LITERALS)
    .map((l) => ({
      id: id('lit', l.message),
      message: l.message,
      ...(l.code ? { code: l.code } : {}),
      occurrences: [...l.occurrences.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    }));

  return {
    scanned_at: new Date().toISOString(),
    file_count: scanned,
    packages: pkgSummary,
    entries: topEntries,
    error_literals: topLiterals,
  };
}
