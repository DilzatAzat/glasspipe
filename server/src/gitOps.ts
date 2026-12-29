import { lstat, readdir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { finishDiff, MAX_DIFF_BYTES, untrackedPreview } from './diff.js';
import { FileAccessError, isInside, segments } from './files.js';
import { Mutex } from './mutex.js';
import { NodeIndex } from './nodeindex.js';
import { git, type ProcResult } from './proc.js';
import type { ProjectContext, ProjectManager } from './projects.js';
import { boardDimension } from './types.js';

const TREE_LIMIT = 2000;
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=all'];
// A daemon launched from a Git hook must not inherit that repository's index or working tree.
const env = {
  GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined, GIT_COMMON_DIR: undefined,
  GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined, GIT_PREFIX: undefined,
  GIT_GLOB_PATHSPECS: undefined, GIT_NOGLOB_PATHSPECS: undefined, GIT_ICASE_PATHSPECS: undefined,
  GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1',
};

function run(dir: string, args: string[], maxBytes?: number, timeoutMs?: number) {
  return git(dir, args, { env, maxBytes, timeoutMs });
}

// Remote URLs in Git diagnostics can include HTTP userinfo.
function diagnostic(text: string) {
  return text.replace(/(https?:\/\/)[^\s/]+@/gi, '$1[redacted]@').trim();
}

function check(r: ProcResult): string {
  if (r.truncated) throw new FileAccessError(500, 'Git output exceeded the safety limit');
  if (r.code !== 0) {
    const message = diagnostic(r.stderr ?? '') || (r.failed ? 'Unable to start git' : 'Git command failed or timed out');
    throw new FileAccessError(r.code === null ? 500 : 400, message);
  }
  return r.stdout;
}

async function output(dir: string, args: string[]) {
  return check(await run(dir, args));
}

function invalid(message: string): never {
  throw new FileAccessError(400, message);
}

function denied(): never {
  throw new FileAccessError(403, 'Path is blocked or outside the project');
}

function fileName(value: unknown): string {
  if (typeof value !== 'string') invalid('Expected a file path');
  const parts = segments(value);
  if (!parts.length || parts.join('/') !== value || value.includes('\uFFFD')) invalid('Expected a relative file path');
  if (parts.some(p => /^\.env|^\.pipeline$|\.(pem|key)$/i.test(p))) denied();
  return value;
}

function visible(name: string) {
  try { return fileName(name) === name; } catch { return false; }
}

// A deleted file can still have an index entry. Check the nearest existing ancestor;
// never follow a link when staging, previewing or deleting a working-tree file.
async function checkedFile(root: string, value: unknown, mustExist = false) {
  const rel = fileName(value);
  const target = path.join(root, rel);
  let probe = target;
  for (;;) {
    try {
      const st = await lstat(probe);
      if (st.isSymbolicLink()) denied();
      const real = await realpath(probe);
      if (!isInside(real, root) || real !== probe) denied();
      if (probe === target && !st.isFile()) invalid('Expected a regular file');
      if (probe !== target && !st.isDirectory()) denied();
      if (probe !== target && mustExist) throw new FileAccessError(404, 'File not found');
      return rel;
    } catch (e) {
      if (e instanceof FileAccessError) throw e;
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || probe === root) denied();
      probe = path.dirname(probe);
    }
  }
}

async function safeFiles(root: string, paths: string[]) {
  const safe: string[] = [];
  for (let i = 0; i < paths.length; i += 32) {
    const batch = await Promise.all(paths.slice(i, i + 32).map(p => checkedFile(root, p).catch(() => null)));
    for (const p of batch) if (p) safe.push(p);
  }
  return safe;
}

// Projects may be subdirectories. Never let implicit Git discovery grant access to a parent repository.
async function isRepo(root: string) {
  const top = await run(root, ['rev-parse', '--show-toplevel']);
  return top.code === 0 && top.stdout.replace(/\n$/, '') === root;
}

function moduleLookup(ctx: ProjectContext) {
  const index = new NodeIndex(ctx.store.boardsView());
  return (files: string[]) => {
    const seen = new Set<string>();
    const modules = [];
    for (const file of files) {
      const hits = index.lookup(file);
      const architecture = hits.filter(([board]) => boardDimension(board) !== 'journey');
      for (const [board, node_id] of (architecture.length ? architecture : hits).slice(0, 4)) {
        const key = `${board.board_id}\0${node_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        modules.push({ board_id: board.board_id, node_id, title: board.nodes.find(n => n.id === node_id)!.title });
      }
    }
    return modules;
  };
}

type Lookup = ReturnType<typeof moduleLookup>;

async function status(ctx: ProjectContext, root: string | null, modules: Lookup) {
  let branch: string | null = null, head: string | null = null;
  let detached = false, ahead = 0, behind = 0;
  const files = [];
  const records = root ? (await output(root, ['status', '--porcelain=v2', '--branch', '-z', '-uall'])).split('\0') : [];
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (!row) continue;
    const fields = row.split(' ');
    if (row.startsWith('# branch.oid ')) head = fields[2] === '(initial)' ? null : fields[2].slice(0, 7);
    else if (row.startsWith('# branch.head ')) {
      detached = fields[2] === '(detached)';
      branch = detached ? null : fields[2];
    } else if (row.startsWith('# branch.ab ')) {
      ahead = Number(fields[2]); behind = -Number(fields[3]);
    } else if ('12u?'.includes(row[0])) {
      // Fixed field counts before the path; preserve spaces, tabs and newlines in filenames.
      const offset = { '1': 8, '2': 9, u: 10, '?': 1 }[row[0]]!;
      const name = fields.slice(offset).join(' ');
      const orig = row[0] === '2' ? records[++i] : undefined;
      if (!visible(name)) continue;
      const untracked = row[0] === '?';
      const [index, working] = untracked ? '??' : fields[1].replace(/\./g, ' ');
      files.push({ path: name, index, working, staged: !untracked && index !== ' ', unstaged: !untracked && working !== ' ',
        untracked, ...(orig && visible(orig) ? { orig_path: orig } : {}), modules: modules([name]) });
    }
  }
  return { project_id: ctx.id, is_git: !!root, branch, head, detached, ahead, behind,
    staged_count: files.filter(f => f.staged).length, unstaged_count: files.filter(f => f.unstaged).length,
    untracked_count: files.filter(f => f.untracked).length, files };
}

async function branches(root: string | null) {
  if (!root) return { current: null, branches: [], worktrees: [] };
  const [ref, list, trees] = await Promise.all([
    run(root, ['symbolic-ref', '--quiet', 'HEAD']),
    output(root, ['for-each-ref', '--format=%(refname:strip=2)%00%(objectname)%00%(subject)%00%(upstream:short)%00%(upstream:track,nobracket)', 'refs/heads/']),
    output(root, ['worktree', 'list', '--porcelain', '-z']),
  ]);
  const current = ref.code === 0 ? ref.stdout.trim().replace(/^refs\/heads\//, '') : null;
  const branches = list.split('\n').filter(Boolean).map(line => {
    const [name, oid, subject, upstream, track] = line.split('\0');
    return { name, current: name === current, head: oid.slice(0, 7), subject, upstream: upstream || undefined,
      ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0), behind: Number(track.match(/behind (\d+)/)?.[1] ?? 0) };
  });
  const worktrees = trees.split('\0\0').filter(Boolean).map(record => {
    const fields = record.split('\0');
    const path = fields[0].slice('worktree '.length);
    return { path, branch: fields.find(f => f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null,
      head: fields.find(f => f.startsWith('HEAD '))?.slice(5, 12) ?? null, current: path === root };
  });
  return { current, branches, worktrees };
}

async function log(root: string | null, limit: string | null, modules: Lookup) {
  if (limit !== null && (!/^\d+$/.test(limit) || +limit < 1 || +limit > 50)) invalid('limit must be 1..50');
  if (!root || (await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) return [];
  const raw = await output(root, ['log', `-n${Number(limit ?? 25)}`, '--no-show-signature', '--no-notes', ...DIFF_FLAGS,
    '--format=%x00%H%x00%s%x00%an%x00%ar', '--name-only', '-z', '--diff-merges=first-parent', 'HEAD', '--']);
  const fields = raw.split('\0');
  const commits = [];
  for (let i = 1; i + 3 < fields.length;) {
    const hash = fields[i++], subject = fields[i++], author = fields[i++], relative_time = fields[i++];
    const files: string[] = [];
    let first = true;
    while (fields[i]) {
      const file = first ? fields[i].replace(/^\n/, '') : fields[i];
      if (files.length < 40 && visible(file)) files.push(file);
      first = false;
      i++;
    }
    i++; // NUL marker before the next commit; no filenames for an empty commit.
    commits.push({ hash, short_hash: hash.slice(0, 7), subject, author, relative_time, files, modules: modules(files) });
  }
  return commits;
}

async function walk(root: string) {
  const files: string[] = [];
  let total = 0;
  const stack = [''];
  while (stack.length) {
    const dir = stack.pop()!;
    const full = path.join(root, dir);
    if (await realpath(full).catch(() => null) !== full) continue;
    const entries = await readdir(full, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      if (!visible(name)) continue;
      if (entry.isDirectory()) stack.push(name);
      if (entry.isFile()) {
        total++;
        if (files.length < TREE_LIMIT) files.push(name);
      }
    }
  }
  return { names: files.sort(), total };
}

async function listTree(ctx: ProjectContext, root: string | null) {
  if (!root) return ctx.dir && !ctx.isDemo ? walk(ctx.dir) : { names: [], total: 0 };
  const raw = await output(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  const unique = [...new Set(raw.split('\0').filter(visible))].sort();
  const names = await safeFiles(root, unique);
  return { names: names.slice(0, TREE_LIMIT), total: names.length };
}

async function tree(ctx: ProjectContext, root: string | null, modules: Lookup) {
  const [{ names, total }, changes] = await Promise.all([listTree(ctx, root), status(ctx, root, modules)]);
  const byName = new Map(changes.files.map(f => [f.path, f]));
  const files = names.map(path => {
    const f = byName.get(path);
    return { path, modules: f?.modules ?? modules([path]),
      ...(f ? { git_status: f.index + f.working, staged: f.staged, unstaged: f.unstaged } : {}) };
  });
  return { files, truncated: total > TREE_LIMIT, total };
}

function emptyDiff(path: string, staged: boolean, commit: string | null) {
  return { path, staged, commit, has_changes: false, truncated: false, diff: '', stats: { additions: 0, deletions: 0 } };
}

async function patch(root: string, args: string[], rel: string, staged: boolean, commit: string | null, paths: string[]) {
  if (!paths.length) return emptyDiff(rel, staged, commit);
  const r = await run(root, [...args, '-p', '--', ...paths], MAX_DIFF_BYTES * 2);
  if (!r.truncated) check(r);
  const { base_commit, ...diff } = finishDiff(rel, commit, r.stdout, r.truncated);
  return { ...diff, staged, commit };
}

async function commitDiff(root: string, hash: string, rel: string) {
  const verified = await run(root, ['rev-parse', '--verify', '--quiet', `${hash}^{commit}`]);
  if (verified.code !== 0) throw new FileAccessError(404, 'Unknown commit');
  const commit = verified.stdout.trim();
  const args = ['diff-tree', '--root', '-r', '--diff-merges=first-parent', '--no-commit-id', ...DIFF_FLAGS];
  // Use NUL-delimited names, never parse the displayed patch to decide what may be shown.
  const [names, stats] = await Promise.all(['--name-status', '--numstat'].map(flag =>
    output(root, [...args, flag, '-z', commit, '--'])));
  const records = names.split('\0');
  const byPath = new Map<string, string>();
  const directories = new Set<string>();
  for (let i = 0; i + 1 < records.length; i += 2) {
    const name = records[i + 1];
    byPath.set(name, records[i]);
    // Even literal Git pathspecs match descendants in file-to-directory transitions.
    for (let j = name.indexOf('/'); j !== -1; j = name.indexOf('/', j + 1)) directories.add(name.slice(0, j));
  }
  const safe = new Set(await safeFiles(root, [...byPath.keys()].filter(p => !directories.has(p) && visible(p))));
  const files_changed = [];
  for (const row of stats.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
    if (!match || !safe.has(match[3])) continue;
    files_changed.push({ path: match[3], status: byPath.get(match[3])!, additions: Number(match[1]) || 0, deletions: Number(match[2]) || 0 });
  }
  const paths = rel ? (safe.has(rel) ? [rel] : []) : [...safe];
  return { ...await patch(root, [...args, commit], rel, false, commit, paths), files_changed };
}

async function diff(dir: string | null, root: string | null, query: URLSearchParams) {
  const hash = query.get('commit');
  const mode = query.get('staged') ?? '0';
  if (hash !== null && !/^[0-9a-f]{4,64}$/i.test(hash)) invalid('Expected a hex commit id');
  if (mode !== '0' && mode !== '1') invalid('staged must be 0 or 1');
  const staged = !hash && mode === '1';
  const rel = query.has('path') ? fileName(query.get('path')) : '';
  if (dir && rel) await checkedFile(dir, rel);
  if (!root) return emptyDiff(rel, staged, hash);
  if (hash) return commitDiff(root, hash, rel);
  if (!rel) invalid('A file path is required');
  const args = ['diff', ...(staged ? ['--cached'] : []), ...DIFF_FLAGS];
  const names = await output(root, [...args, '--name-only', '-z', '--', rel]);
  if (names && names !== `${rel}\0`) invalid('Expected a single file');
  if (!names && !staged && await isUntracked(root, rel)) {
    const { base_commit, ...preview } = await untrackedPreview(path.join(root, rel), rel, null);
    return { ...preview, staged, commit: null };
  }
  return patch(root, args, rel, staged, null, names ? [rel] : []);
}

async function isUntracked(root: string, rel: string) {
  return (await output(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', rel])) === `${rel}\0`;
}

export async function gitRead(ctx: ProjectContext, op: string, query: URLSearchParams) {
  const root = !ctx.isDemo && ctx.dir && await isRepo(ctx.dir) ? ctx.dir : null;
  const modules = moduleLookup(ctx);
  const meta = { project_id: ctx.id, is_git: !!root };
  const scope = root ? { project_id: ctx.id } : meta;
  switch (op) {
    case 'status': return status(ctx, root, modules);
    case 'branches': return { ...meta, ...await branches(root) };
    case 'log': return { ...meta, commits: await log(root, query.get('limit'), modules) };
    case 'tree': return { ...scope, ...await tree(ctx, root, modules) };
    case 'diff': return { ...scope, ...await diff(ctx.dir, root, query) };
    default: invalid('Invalid Git operation');
  }
}

type Body = Record<string, unknown>;
function only(body: Body, ...keys: string[]) {
  if (Object.keys(body).some(k => !keys.includes(k))) invalid('Unexpected Git operation argument');
}

async function stage(root: string, body: Body, unstage: boolean) {
  only(body, 'paths', 'all');
  const all = body.all === true;
  if (body.all !== undefined && typeof body.all !== 'boolean') invalid('all must be boolean');
  const paths = body.paths;
  if (all ? paths !== undefined : !Array.isArray(paths) || !paths.length) invalid('Pass paths or all: true');
  // Expand -A against a validated list so a secret, link or newly created file cannot
  // hitch a ride on a bulk stage. Disable rename detection to include both sides.
  const raw = await output(root, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames']);
  const candidates = new Set(raw.split('\0').filter(row => row && (unstage ? ![' ', '?'].includes(row[0]) : row[1] !== ' ')).map(row => row.slice(3)));
  const selected = all ? await safeFiles(root, [...candidates]) : [];
  if (!all && Array.isArray(paths)) {
    for (const value of paths) {
      const rel = await checkedFile(root, value);
      if (!candidates.has(rel)) invalid('File has no applicable changes');
      selected.push(rel);
    }
  }
  if (!selected.length) return;
  let args = ['add', ...(all ? ['-A'] : [])];
  if (unstage) {
    const head = await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head.code !== 0 && head.code !== 1) check(head);
    args = head.code === 0 ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-q'];
  }
  await output(root, [...args, '--', ...selected]);
}

async function mutate(root: string, op: string, body: Body) {
  switch (op) {
    case 'stage': case 'unstage':
      await stage(root, body, op === 'unstage');
      return {};
    case 'discard': {
      only(body, 'path', 'untracked');
      if (body.untracked !== undefined && typeof body.untracked !== 'boolean') invalid('untracked must be boolean');
      const rel = await checkedFile(root, body.path, body.untracked === true);
      if (body.untracked) {
        if (!await isUntracked(root, rel)) invalid('Not an untracked file');
        await checkedFile(root, rel, true);
        await unlink(path.join(root, rel));
      } else {
        const tracked = await output(root, ['ls-files', '--cached', '-z', '--', rel]);
        if (tracked !== `${rel}\0`) invalid('Expected one tracked file');
        await output(root, ['checkout', '--', rel]);
      }
      return {};
    }
    case 'commit': {
      only(body, 'message');
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.includes('\0') || message.length > 4000) invalid('Expected a commit message of 1..4000 characters');
      const staged = await output(root, ['diff', '--cached', '--name-only', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', '--']);
      if (!staged) invalid('No staged changes to commit');
      for (const file of staged.split('\0').filter(Boolean)) fileName(file);
      await output(root, ['commit', '-m', message, '--']);
      const [hash, subject] = (await output(root, ['log', '-1', '--format=%H%x00%s', '--no-show-signature', 'HEAD', '--'])).trimEnd().split('\0');
      return { hash, subject };
    }
    case 'checkout': {
      only(body, 'branch');
      const name = body.branch;
      if (typeof name !== 'string' || !name || name.startsWith('-') || name.includes('\0')) invalid('Invalid branch');
      const format = await run(root, ['check-ref-format', '--branch', name]);
      if (format.code !== 0 || format.stdout !== `${name}\n` ||
          (await run(root, ['show-ref', '--verify', '--quiet', '--', `refs/heads/${name}`])).code !== 0) invalid('Expected an existing local branch');
      // Switching must not materialize or remove Glasspipe state from another branch.
      const changed = await output(root, ['diff', '--cached', ...DIFF_FLAGS, '--name-only', '-z', `refs/heads/${name}`, '--']);
      if (changed.split('\0').some(p => /(^|\/)\.pipeline(\/|$)/i.test(p))) denied();
      await output(root, ['switch', '--', name]);
      return {};
    }
    case 'push': {
      only(body);
      const result = await run(root, ['push'], 256 * 1024, 30_000);
      check(result);
      return { output: diagnostic([result.stdout, result.stderr].filter(Boolean).join('\n')) };
    }
    default: invalid('Invalid Git operation');
  }
}

const locks = new WeakMap<ProjectContext, Mutex>();

export async function gitWrite(manager: ProjectManager, ctx: ProjectContext, op: string, body: Body) {
  let lock = locks.get(ctx);
  if (!lock) {
    lock = new Mutex();
    locks.set(ctx, lock);
  }
  return lock.run(async () => {
    if (!ctx.dir || !await isRepo(ctx.dir)) invalid('Project is not a Git worktree root');
    const result = await mutate(ctx.dir, op, body);
    await manager.rescan(ctx); // refresh derived data and publish a project-scoped WS snapshot
    return { project_id: ctx.id, ok: true, ...result, status: await status(ctx, ctx.dir, moduleLookup(ctx)) };
  });
}
