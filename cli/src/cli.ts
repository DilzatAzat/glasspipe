import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CliError, host, inspect, origin, resolveProject, stateRoot, version } from './control.js';
import { ensureDaemon, launcher, resource, runDaemon, stopDaemon } from './daemon.js';
import { openUrl } from './open.js';
import type { SetupClientId } from './setup/index.js';

const usage = `glasspipe [dir] [--no-open] [--json] [--port N]
glasspipe status | stop [--json]
glasspipe mcp [--port N]
glasspipe tui [dir] [--port N] [--view work|journey|arch|git] [--once] [--width N] [--height N]
glasspipe hook <claude|codex|agy> <stop|prompt>
glasspipe drift [dir] [--json] [--port N]
glasspipe doctor [dir] [--json] [--port N]
glasspipe setup [--no-hooks] [--client codex,claude,cursor,agy] [--dry-run] [--yes] [--json] [--undo receipt]`;
function invalid(): never {
  throw new CliError(2, usage);
}
const bool = { type: 'boolean' } as const;
const str = { type: 'string' } as const;
const flags = {
  open: { json: bool, 'no-open': bool, port: str },
  status: { json: bool },
  stop: { json: bool },
  mcp: { port: str },
  tui: { port: str, view: str, once: bool, width: str, height: str },
  drift: { json: bool, port: str },
  doctor: { json: bool, port: str },
  setup: { client: str, 'no-hooks': bool, 'dry-run': bool, yes: bool, json: bool, undo: str },
  daemon: { port: str, host: str, 'state-dir': str },
};
function parse(args: string[]) {
  const command =
    Object.hasOwn(flags, args[0]) && args[0] !== 'open' ? (args.shift() as keyof typeof flags) : 'open';
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { ...flags.open, ...flags.setup, ...flags.daemon, ...flags.tui },
      allowPositionals: ['open', 'tui', 'drift', 'doctor'].includes(command),
    });
    if (Object.keys(values).some((key) => !Object.hasOwn(flags[command], key))) invalid();
    if (positionals.length > 1 || Object.values(values).includes('')) invalid();
    const rawPort = values.port ?? (command === 'mcp' ? process.env.GLASSPIPE_PORT : undefined);
    const port = rawPort === undefined ? undefined : Number(rawPort);
    if (port !== undefined && (!/^\d+$/.test(String(rawPort)) || port < 1 || port > 65535)) invalid();
    return { command, values, dir: positionals[0] ?? process.cwd(), port };
  } catch {
    invalid();
  }
}
async function register(dir: string, port?: number) {
  let path: string;
  try {
    if (!dir) throw new Error();
    path = realpathSync(dir);
    if (!statSync(path).isDirectory()) throw new Error();
    accessSync(path, constants.R_OK | constants.X_OK);
  } catch {
    throw new CliError(5, '项目目录不存在或不可访问。');
  }
  const live = await ensureDaemon(port);
  const base = origin(live.port);
  const { project_id, project_name, project_dir, url, created } = await resolveProject(live, path);
  if (
    typeof project_id !== 'string' ||
    !project_id.trim() ||
    /[\x00-\x1f\x7f]/.test(project_id) ||
    typeof project_name !== 'string' ||
    project_dir !== path ||
    typeof created !== 'boolean' ||
    url !== `${base}/?project=${encodeURIComponent(project_id)}`
  )
    throw new CliError(4, '项目响应地址或标识不匹配。');
  return {
    project_id,
    project_name,
    project_dir,
    url,
    version: live.version,
    instance_id: live.instance_id,
    created,
  };
}
async function main(args: string[]) {
  if (args[0] === 'hook') {
    // Never let CLI option errors or hook failures interrupt the caller.
    let result = {};
    try {
      const { runHook } = await import('./hook.js');
      result = await runHook(args.slice(1));
    } catch {
      /* fail open */
    }
    process.stdout.on('error', () => process.exit(0));
    process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
    return 0;
  }
  if (args.length === 1 && ['--help', '-h', '--version'].includes(args[0])) {
    console.log(args[0] === '--version' ? version : usage);
    return 0;
  }
  const { command, values, dir, port } = parse(args);
  const output = (data: unknown, text: string) => console.log(values.json ? JSON.stringify(data) : text);
  const setupOptions = () => ({
    stateRoot,
    launcherCommand: process.execPath,
    launcherArgs: [launcher, 'mcp'],
    skillSourcePath: resource('skills/glasspipe/SKILL.md', 'skills/glasspipe/SKILL.md'),
  });
  switch (command) {
    case 'drift':
    case 'doctor': {
      const { diagnose } = await import('./doctor.js');
      const result = await diagnose(command, dir, port, setupOptions());
      output(result.data, result.text);
      return result.code;
    }
    case 'tui': {
      const { view, once } = values;
      if (view !== undefined && view !== 'work' && view !== 'journey' && view !== 'arch' && view !== 'git')
        invalid();
      const size = (raw?: string) => {
        if (raw === undefined) return;
        if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 4096) invalid();
        return Number(raw);
      };
      const width = size(values.width);
      const height = size(values.height);
      if (!once && !(process.stdin.isTTY && process.stdout.isTTY))
        throw new CliError(2, '交互模式需要终端，请使用 glasspipe tui --once 输出快照。');
      const { runTui } = await import('./tui/index.js');
      const project = await register(dir, port);
      await runTui(Number(new URL(project.url).port || 80), project.project_id, { once, view, width, height });
      break;
    }
    case 'daemon':
      if (values.host !== undefined && values.host !== host) invalid();
      await runDaemon(port ?? 3100, resolve(String(values['state-dir'] ?? stateRoot)));
      break;
    case 'status': {
      const info = await inspect();
      const { status } = info;
      if (info.status !== 'running') {
        output({ status }, status);
        return status === 'stopped' ? 3 : 4;
      }
      const { pid, port, version, protocol, instance_id, ws_clients, mcp_sessions, projects_loaded } =
        info.live;
      const data = {
        status,
        pid,
        port,
        version,
        protocol,
        instance_id,
        ws_clients,
        mcp_sessions,
        projects_loaded,
      };
      output(
        data,
        Object.entries(data)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\n'),
      );
      break;
    }
    case 'stop':
      await stopDaemon();
      output({ status: 'stopped' }, 'stopped');
      break;
    case 'setup': {
      const { runSetupCommand } = await import('./setup/index.js');
      try {
        for (const file of [process.execPath, launcher]) {
          if (!isAbsolute(file) || !statSync(file).isFile()) throw new Error();
          accessSync(file, file === launcher ? constants.R_OK : constants.X_OK);
        }
      } catch {
        throw new CliError(6, '启动程序路径无效或不可访问。');
      }
      const result = await runSetupCommand({
        clients: values.client ? (String(values.client).split(',') as SetupClientId[]) : undefined,
        dryRun: !!values['dry-run'],
        yes: !!values.yes,
        json: !!values.json,
        undo: values.undo ? resolve(String(values.undo)) : undefined,
        ...setupOptions(),
        noHooks: !!values['no-hooks'],
      });
      output(result, result.summary);
      return result.exitCode;
    }
    case 'mcp': {
      const { proxy } = await import('./mcpProxy.js');
      await proxy(port);
      break;
    }
    case 'open': {
      const result = await register(dir, port);
      if (!values['no-open']) await openUrl(result.url);
      output(result, result.url);
      break;
    }
  }
  return 0;
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(
    e instanceof CliError ? e.message : 'Glasspipe 启动或通信失败，请检查服务状态和 daemon.log。',
  );
  process.exitCode = e instanceof CliError ? e.exitCode : 7;
}
