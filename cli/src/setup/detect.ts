import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { absolute, inside, stat, uid, workspaceGuard } from './actions.js';
import { registeredProjects } from './registry.js';
import { clients, Conflict, reason, type SetupClientId, type SetupCommandOptions } from './types.js';

export interface Target {
  client: SetupClientId;
  config: string;
  hooks?: string;
  skill: string;
  detected: boolean;
  binary?: string;
  legacyConfig?: string;
  legacySkill?: string;
}
export interface Context {
  opts: SetupCommandOptions;
  home: string;
  env: NodeJS.ProcessEnv;
  state: string;
  targets: Target[];
  registryWarning?: string;
  checkDestination: (path: string) => void;
}
function trusted(path: string, directory = false) {
  try {
    const full = absolute(realpathSync(path));
    if (dirname(full) === full) return;
    if (!directory) accessSync(full, constants.X_OK);
    for (let p = full; dirname(p) !== p; p = dirname(p)) {
      const info = stat(p);
      if (!info || (p === full && !(directory ? info.isDirectory() : info.isFile()))) return;
      if (uid === undefined) continue;
      if (info.uid !== 0 && info.uid !== uid) return;
      // The executable itself must never be group/world writable. Homebrew's
      // parent directories may be writable by macOS administrators (gid 80).
      if (p === full && info.mode & 0o022) return;
      if (info.isDirectory() && !(info.mode & 0o1000)) {
        if (info.mode & 0o002) return;
        if (info.mode & 0o020 && !(process.platform === 'darwin' && info.gid === 80)) return;
      }
    }
    return full;
  } catch {
    return;
  }
}
function binary(env: NodeJS.ProcessEnv, names: string[]) {
  for (const dir of env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const path = trusted(join(dir, process.platform === 'win32' ? name + '.exe' : name));
      if (path) return path;
    }
  }
}
const skill = (base: string) => join(base, 'skills', 'glasspipe', 'SKILL.md');
export function context(opts: SetupCommandOptions): Context {
  const home = absolute(opts.homeDir ?? homedir()),
    state = absolute(opts.stateRoot);
  const guard = workspaceGuard(home);
  let projects: ReturnType<typeof registeredProjects> = [];
  let registryWarning: string | undefined;
  try {
    projects = registeredProjects(state);
  } catch (error) {
    if (!opts.undo) throw error;
    registryWarning = `警告：${reason(error)}；仅按已验证的回执撤销。`;
  }
  const checkDestination = (path: string) => {
    guard(path);
    if (projects.some(({ project_dir }) => inside(project_dir, path)))
      throw new Conflict('目标位于已登记的项目内');
  };
  checkDestination(state);
  const isolated = home !== absolute(homedir());
  // Never inherit host config paths or run host binaries when targeting a fixture HOME.
  const env: NodeJS.ProcessEnv = {
    ...(opts.env ?? (isolated ? {} : process.env)),
    HOME: home,
    USERPROFILE: home,
  };
  const codex = env.CODEX_HOME ? absolute(env.CODEX_HOME) : join(home, '.codex');
  const gemini = join(home, '.gemini'),
    legacy = join(gemini, 'antigravity');
  const layouts: Record<SetupClientId, [string, string, string[], string, string[]]> = {
    codex: [join(codex, 'config.toml'), skill(join(home, '.agents')), ['codex'], 'Codex', []],
    claude: [
      join(home, '.claude.json'),
      skill(join(home, '.claude')),
      ['claude'],
      'Claude Code',
      [join(home, '.claude', 'settings.json')],
    ],
    cursor: [
      join(home, '.cursor', 'mcp.json'),
      skill(join(home, '.cursor')),
      ['cursor'],
      'Cursor',
      [join(home, '.cursor', 'settings.json')],
    ],
    agy: [
      join(gemini, 'config', 'mcp_config.json'),
      skill(join(gemini, 'config')),
      ['agy', 'antigravity'],
      'Antigravity',
      [join(legacy, 'mcp_config.json')],
    ],
  };
  if (dirname(home) === home || dirname(state) === state || home === state)
    throw new Conflict('用户目录或状态目录无效');
  const hookPaths = {
    codex: join(codex, 'hooks.json'),
    claude: join(home, '.claude', 'settings.json'),
    agy: join(gemini, 'config', 'hooks.json'),
    cursor: undefined,
  };
  const targets = clients.map((client): Target => {
    const [config, skillPath, names, app, otherConfigs] = layouts[client];
    const hooks = hookPaths[client];
    const found = binary(env, names);
    const exe = found && (!isolated || opts.execCommand || inside(home, found)) ? found : undefined;
    const appRoots = [join(home, 'Applications'), ...(!isolated ? ['/Applications'] : [])];
    const detected =
      !!exe ||
      (!!hooks && !!stat(hooks)) ||
      [config, ...otherConfigs].some((p) => !!stat(p)) ||
      appRoots.some((dir) => !!trusted(join(dir, app + '.app'), true));
    return {
      client,
      config,
      hooks,
      skill: skillPath,
      detected,
      binary: exe,
      ...(client === 'agy'
        ? { legacyConfig: join(legacy, 'mcp_config.json'), legacySkill: skill(legacy) }
        : {}),
    };
  });
  return { opts, home, env, state, targets, checkDestination, registryWarning };
}
