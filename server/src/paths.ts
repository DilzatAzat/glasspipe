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

export type PathProblem = 'nul' | 'traversal' | 'too_long';

/**
 * Normalized repo-relative path, or a problem: NUL bytes, a ".." segment (would leave the
 * project), or longer than `max`. Empty input gives "" (callers skip it).
 */
export function cleanRepoPath(raw: string, max = 400): { path: string } | { problem: PathProblem } {
  if (raw.includes('\0')) return { problem: 'nul' };
  const p = normalizeRepoPath(raw);
  if (p.split('/').some((seg) => seg === '..')) return { problem: 'traversal' };
  if (p.length > max) return { problem: 'too_long' };
  return { path: p };
}
