export const clients = ['codex', 'claude', 'cursor', 'agy'] as const;
export type SetupClientId = (typeof clients)[number];

export interface SetupCommandOptions {
  clients?: SetupClientId[];
  dryRun?: boolean;
  noHooks?: boolean;
  yes?: boolean;
  json?: boolean;
  undo?: string;
  stateRoot: string;
  skillSourcePath: string;
  launcherCommand: string;
  launcherArgs: string[];
  isTTY?: boolean;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  promptConfirm?: (planText: string) => Promise<boolean>;
  execCommand?: (
    cmd: string,
    args: string[],
    env?: NodeJS.ProcessEnv,
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
}

export type Status =
  | 'add'
  | 'noop'
  | 'conflict'
  | 'error'
  | 'applied'
  | 'undo'
  | 'undone'
  | 'skipped'
  | 'rolled_back'
  | 'partial';
export interface SetupAction {
  kind: 'mcp' | 'skill' | 'hooks';
  path: string;
  field: string;
  status: Status;
  reason?: string;
}
export interface ClientSetupResult {
  client: SetupClientId;
  detected: boolean;
  status: Status;
  actions: SetupAction[];
}
export interface SetupCommandResult {
  exitCode: number;
  mode: 'plan' | 'apply' | 'undo';
  receiptPath?: string;
  clients: ClientSetupResult[];
  summary: string;
}

export class Conflict extends Error {}
export class Drift extends Conflict {
  constructor() {
    super('配置在操作期间发生变化，请关闭客户端后重试');
  }
}
// Never propagate filesystem errors, config text or child process diagnostics to stdout.
export const reason = (error: unknown) =>
  error instanceof Conflict ? error.message : '无法安全读写文件，请检查权限和路径';
export type ServerEntry = { command: string; args: string[]; type?: 'stdio' };
export interface Insertion {
  at: number;
  text: string;
}
