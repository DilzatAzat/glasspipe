import { isAbsolute, join } from 'node:path';
import { absolute, read } from './actions.js';
import { Conflict, reason } from './types.js';

export type Project = { project_id: string; project_dir: string };

/** Match server/projectRegistry.validId; path safety is checked separately at file access. */
function validId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 200 &&
    !/[\x00-\x1f\x7f/\\]/.test(id) &&
    id.trim() === id
  );
}

/** Read only: never register the caller's directory or migrate registry data. */
export function registeredProjects(state: string): Project[] {
  const path = join(absolute(state), 'projects.json');
  let data;
  try {
    const file = read(path);
    if (file.hash === null) return [];
    data = JSON.parse(file.text);
  } catch (error) {
    // JSON.parse diagnostics may include configuration contents. Report only the offset.
    if (error instanceof SyntaxError) {
      const offset = /position (\d+)/.exec(error.message)?.[1];
      throw new Conflict(`${path} 解析失败：JSON 语法错误${offset ? `（位置 ${offset}）` : ''}`);
    }
    throw new Conflict(`${path} 读取失败：${reason(error)}`);
  }
  if (!Array.isArray(data?.projects) || (data.schema !== undefined && data.schema !== 2))
    throw new Conflict(`${path} 解析失败：schema 或 projects 列表无效`);
  const ids = new Set<string>();
  const dirs = new Set<string>();
  for (const [i, row] of data.projects.entries()) {
    const { project_id: id, project_dir: dir } = row ?? {};
    if (
      !validId(id) ||
      id === 'demo' ||
      typeof dir !== 'string' ||
      !isAbsolute(dir) ||
      dir.includes('\0') ||
      ids.has(id) ||
      dirs.has(dir)
    )
      throw new Conflict(`${path} 解析失败：projects[${i}] 的 ID 或目录无效或重复`);
    dirs.add(dir);
    ids.add(id);
  }
  return data.projects;
}
