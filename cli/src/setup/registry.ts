import { isAbsolute, join } from 'node:path';
import { absolute, read } from './actions.js';
import { Conflict } from './types.js';

export type Project = { project_id: string; project_dir: string };

/** Read only: never register the caller's directory or migrate registry data. */
export function registeredProjects(state: string): Project[] {
  const file = read(join(absolute(state), 'projects.json'));
  if (file.hash === null) return [];
  const { schema, projects } = JSON.parse(file.text);
  const ids = new Set<string>();
  const dirs = new Set<string>();
  if ((schema !== undefined && schema !== 2) || !Array.isArray(projects)) throw new Conflict('项目列表无效');
  for (const { project_id: id, project_dir: dir } of projects) {
    if (
      typeof id !== 'string' ||
      !id ||
      id.length > 200 ||
      id.trim() !== id ||
      /[\x00-\x1f\x7f/\\:]/.test(id) ||
      ['.', '..', 'demo'].includes(id) ||
      typeof dir !== 'string' ||
      !isAbsolute(dir) ||
      dir.includes('\0') ||
      ids.has(id) ||
      dirs.has(dir)
    ) {
      throw new Conflict('项目列表无效');
    }
    dirs.add(dir);
    ids.add(id);
  }
  return projects;
}
