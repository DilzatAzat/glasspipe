/**
 * Repo-relative path helpers shared by anchors, requests, runs, the macro view, sessions and
 * the watcher. Paths here always use "/" and are relative to the project directory.
 */

/** True when `child` is `parent` or inside it (both absolute, or both repo-relative). */
export function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
}

/** True when an anchor path (a file or a directory) covers `file`. */
export function covers(anchorPath: string, file: string): boolean {
  const a = anchorPath.replace(/\/+$/, '');
  return file === a || file.startsWith(`${a}/`);
}

/** Backslashes to "/", leading "./" and surrounding "/" removed, whitespace trimmed. */
export function normalizeRepoPath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+|\/+$/g, '').trim();
}

export type PathProblem = 'nul' | 'traversal' | 'too_long' | 'absolute';

/** Top-level directories of macOS / Linux that are never a repo's own folder names. */
const SYSTEM_ROOTS = ['Users', 'home', 'root', 'tmp', 'private', 'var', 'Volumes', 'mnt', 'opt', 'usr', 'etc', 'System', 'Library', 'Applications', 'proc', 'dev'];

/**
 * Normalized repo-relative path, or a problem: NUL bytes, a ".." segment (would leave the
 * project), an absolute path that is not inside the project, or longer than `max`. Empty
 * input gives "" (callers skip it).
 *
 * The contract is repo-relative ("server/src/a.ts"). For compatibility a leading or trailing
 * "/" is dropped ("/server/src/a.ts/" means the repo-root path). Absolute paths are accepted
 * only when `roots` (the project directory and its real path) is given and the path is inside
 * one of them; it is then made relative. Windows drive paths ("C:/work/a.ts", "C:\\work"), UNC
 * paths and home paths ("~/x") are always refused, as is a path that names a project root
 * from outside it. The file does not need to exist (a deleted file still has a diff).
 */
export function cleanRepoPath(raw: string, max = 400, roots: string[] = []): { path: string } | { problem: PathProblem } {
  if (raw.includes('\0')) return { problem: 'nul' };
  let text = raw.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:(\/|$)/.test(text) || text.startsWith('//') || text.startsWith('~')) return { problem: 'absolute' };
  const clean = roots.map((r) => r.replace(/\/+$/, '')).filter((r) => r.startsWith('/'));
  const root = clean.find((r) => isInside(text, r));
  if (root) text = text.slice(root.length);
  else if (text.startsWith('/')) {
    // A local absolute path outside the project ("/Users/other/x.ts", "/tmp/x"): its first
    // segment is a system directory or the first segment of the project path. Anything else
    // keeps the old meaning, "/src/a.ts" = the repo-root path "src/a.ts".
    const first = text.split('/').find(Boolean) ?? '';
    const local = new Set([...SYSTEM_ROOTS, ...clean.map((r) => r.split('/').find(Boolean) ?? '')]);
    if (local.has(first)) return { problem: 'absolute' };
  }
  const p = normalizeRepoPath(text);
  if (p.split('/').some((seg) => seg === '..')) return { problem: 'traversal' };
  if (p.length > max) return { problem: 'too_long' };
  return { path: p };
}

/** Message for a rejected path entry of `field` ("files", "files_changed"). */
export function pathProblemMessage(field: string, entry: string, problem: PathProblem): string {
  switch (problem) {
    case 'traversal':
      return `"${field}" entry "${entry}" must stay inside the project (no "..")`;
    case 'nul':
      return `"${field}" entries must not contain NUL`;
    case 'absolute':
      return `"${field}" entry "${entry}" must be a repo-relative path (e.g. "src/app.ts"), not an absolute path outside the project`;
    default:
      return `"${field}" entries must be at most 400 characters`;
  }
}
