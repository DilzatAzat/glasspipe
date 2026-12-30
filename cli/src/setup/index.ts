import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { locked } from './actions.js';
import { apply, conflicts } from './apply.js';
import { context } from './detect.js';
import { plan, validSkill } from './plan.js';
import { undoPlan } from './receipt.js';
import {
  clients,
  Conflict,
  reason,
  type ClientSetupResult,
  type SetupCommandOptions,
  type SetupCommandResult,
  type Status,
} from './types.js';
export type {
  ClientSetupResult,
  SetupAction,
  SetupClientId,
  SetupCommandOptions,
  SetupCommandResult,
  Status,
} from './types.js';

export const codexHooksNote = '启动 Codex 后若出现 hooks 审查提示，请批准 glasspipe 的 Stop / UserPromptSubmit。';

type Mode = SetupCommandResult['mode'];
const order: Status[] = [
  'partial',
  'error',
  'conflict',
  'skipped',
  'rolled_back',
  'undone',
  'applied',
  'undo',
  'add',
  'noop',
];
function result(
  mode: Mode,
  list: ClientSetupResult[],
  receiptPath?: string,
  failure?: string,
  warning?: string,
): SetupCommandResult {
  const lines: string[] = [];
  let problem = !!failure;
  for (const client of list) {
    client.status = order.find((status) => client.actions.some((a) => a.status === status)) ?? 'noop';
    if (['partial', 'error', 'conflict', 'skipped', 'rolled_back'].includes(client.status)) problem = true;
    for (const action of client.actions) {
      lines.push(
        `${client.client}: ${action.status} ${action.path} [${action.field}]${action.reason ? ' · ' + action.reason : ''}`,
      );
    }
  }
  if (warning) lines.push(warning);
  const codex = list.find((c) => c.client === 'codex');
  if (mode === 'apply' && codex?.actions.some((a) => a.kind === 'hooks' && a.status === 'applied'))
    lines.push(codexHooksNote);
  if (failure) lines.push(failure);
  if (!lines.length) lines.push('未检测到可配置的客户端');
  if (receiptPath) lines.push(`回执：${receiptPath}`);
  return { mode, clients: list, receiptPath, exitCode: problem ? 6 : 0, summary: lines.join('\n') };
}
async function approve(opts: SetupCommandOptions, summary: string) {
  if (opts.dryRun) return false;
  if (opts.yes) return true;
  if (!(opts.isTTY ?? process.stdin.isTTY) || opts.json) return false;
  if (opts.promptConfirm) return opts.promptConfirm(summary);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test(
      (await rl.question(`${summary}\n仅操作上述用户文件，请先退出相关客户端。继续？[y/N] `)).trim(),
    );
  } finally {
    rl.close();
  }
}
function valid(opts: SetupCommandOptions) {
  const path = (v: unknown) => typeof v === 'string' && isAbsolute(v) && !/[\x00-\x1f\x7f]/.test(v);
  return (
    (!opts.clients ||
      (Array.isArray(opts.clients) &&
        opts.clients.length > 0 &&
        opts.clients.every((c) => clients.includes(c)))) &&
    (opts.undo === undefined || (path(opts.undo) && !opts.clients)) &&
    path(opts.stateRoot) &&
    (opts.homeDir === undefined || path(opts.homeDir)) &&
    path(opts.skillSourcePath) &&
    path(opts.launcherCommand) &&
    Array.isArray(opts.launcherArgs) &&
    opts.launcherArgs.at(-1) === 'mcp' &&
    [opts.launcherCommand, ...opts.launcherArgs].every(
      (x) => typeof x === 'string' && !/[\x00-\x1f\x7f]/.test(x),
    )
  );
}

export async function runSetupCommand(opts: SetupCommandOptions): Promise<SetupCommandResult> {
  let warning: string | undefined;
  let mode: Mode = 'plan',
    list: ClientSetupResult[] = [];
  try {
    if (!valid(opts)) return { exitCode: 2, mode, clients: [], summary: '无效的客户端、路径或 setup 参数' };
    const ctx = context(opts);
    const planOnly = opts.dryRun || (!opts.yes && (!(opts.isTTY ?? process.stdin.isTTY) || opts.json));
    if (opts.undo) {
      warning = ctx.registryWarning;
      const preview = undoPlan(ctx);
      list = preview.clients;
      const report = result('plan', list, preview.path, undefined, warning);
      if (planOnly) return { ...report, exitCode: 0 };
      if (!list.some((c) => c.actions.some((a) => a.status === 'undo'))) return { ...report, mode: 'undo' };
      if (!(await approve(opts, report.summary))) return report;
      mode = 'undo';
      return await locked(ctx.state, async () => {
        const undo = undoPlan(ctx);
        const approved = new Set(
          preview.clients.flatMap((c) => c.actions.filter((a) => a.status === 'undo').map((a) => a.path)),
        );
        if (
          preview.version !== undo.version ||
          undo.clients.some((c) => c.actions.some((a) => a.status === 'undo' && !approved.has(a.path)))
        ) {
          throw new Conflict('撤销范围在确认后发生变化，请重新核对回执');
        }
        list = undo.clients;
        undo.apply();
        return result(mode, list, undo.path, undefined, warning);
      });
    }
    const source = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(
      readFileSync(opts.skillSourcePath),
    );
    if (!validSkill(source)) throw new Conflict('随包 Skill 的 frontmatter 无效');
    const preview = plan(ctx, source);
    list = preview.clients;
    const report = result('plan', list);
    if (planOnly) return { ...report, exitCode: 0 };
    if (conflicts(preview) || !preview.changes.length) return { ...report, mode: 'apply' };
    if (!(await approve(opts, report.summary))) return report;
    mode = 'apply';
    return await locked(ctx.state, async () => {
      const outcome = await apply(ctx, source, preview);
      return result(mode, outcome.clients, outcome.receiptPath, outcome.failure);
    });
  } catch (error) {
    return result(mode, list, undefined, reason(error), warning);
  }
}
