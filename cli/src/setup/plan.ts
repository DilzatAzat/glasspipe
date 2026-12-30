import { absolute, digest, read, stat, type Snapshot } from './actions.js';
import type { Context, Target } from './detect.js';
import { hookEdits, spliceHooks } from './hooks.js';
import { hasLegacyEntry, jsonEdit } from './jsonc.js';
import { tomlEdit } from './toml.js';
import {
  Conflict,
  reason,
  type ClientSetupResult,
  type Insertion,
  type ServerEntry,
  type SetupAction,
} from './types.js';

export interface Change {
  target: Target;
  action: SetupAction;
  before: Snapshot;
  after: string;
  insertion?: Insertion;
  hookEdits?: Insertion[];
  native?: string;
}
export interface Plan {
  clients: ClientSetupResult[];
  changes: Change[];
  dependencies: Map<string, Snapshot>;
}
export function validSkill(text: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(text);
  if (!header || !header[2].trim() || text.includes('\0')) return false;
  const fields = header[1].split(/\r?\n/);
  return (
    fields.filter((f) => /^name\s*:/.test(f)).length === 1 &&
    fields.some((f) => /^name:\s*glasspipe\s*$/.test(f)) &&
    fields.filter((f) => /^description\s*:/.test(f)).length === 1 &&
    fields.some((f) => /^description:\s*\S/.test(f))
  );
}
export function field(target: Target, kind: SetupAction['kind']) {
  if (kind === 'hooks')
    return target.client === 'agy' ? 'glasspipe.Stop+PreInvocation' : 'hooks.Stop+UserPromptSubmit';
  return kind === 'skill'
    ? 'SKILL.md'
    : target.client === 'codex'
      ? 'mcp_servers.glasspipe'
      : 'mcpServers.glasspipe';
}
export function editor(target: Target) {
  return target.client === 'codex' ? tomlEdit : jsonEdit;
}
export function entry(ctx: Context, target: Target): ServerEntry {
  return {
    ...(target.client === 'claude' ? { type: 'stdio' as const } : {}),
    command: ctx.opts.launcherCommand,
    args: ctx.opts.launcherArgs,
  };
}
export function checkBusy(path: string) {
  if (stat(path + '.lock')) throw new Conflict('客户端正在写配置，请关闭客户端后重试');
}
function configChange(
  ctx: Context,
  target: Target,
  action: SetupAction,
  before: Snapshot,
): Change | undefined {
  const item = entry(ctx, target),
    edit = editor(target);
  const text = before.hash === null && target.client !== 'codex' ? '{}\n' : before.text;
  const insertion = edit(text, item);
  if (!insertion) return;
  checkBusy(action.path);
  const after = text.slice(0, insertion.at) + insertion.text + text.slice(insertion.at);
  if (edit(after, item)) throw new Conflict('新配置校验失败');
  let native: string | undefined;
  // Native tools do not promise to preserve comments/trailing commas. Only use
  // Claude's user-scope writer with strict JSON and an unambiguous client home.
  if (target.client === 'claude' && target.binary && !ctx.env.CLAUDE_CONFIG_DIR) {
    try {
      JSON.parse(text);
      native = target.binary;
    } catch {
      /* JSONC: splice without reserializing. */
    }
  }
  return { target, action, before, after, insertion, native };
}
export function plan(ctx: Context, source: string): Plan {
  const { opts, targets } = ctx;
  const result: Plan = { clients: [], changes: [], dependencies: new Map() };
  const inspect = (path: string) => {
    ctx.checkDestination(path);
    if (!result.dependencies.has(path)) result.dependencies.set(path, read(path));
    return result.dependencies.get(path)!;
  };
  const shared = targets.find((t) => t.client === 'codex')!.skill;
  const hash = digest(source);
  for (const target of targets) {
    const { client, detected } = target;
    if (opts.clients ? !opts.clients.includes(client) : !detected) continue;
    const record: ClientSetupResult = { client, detected, status: 'noop', actions: [] };
    result.clients.push(record);
    for (const kind of ['mcp', 'skill', 'hooks'] as const) {
      if (kind === 'hooks' && opts.noHooks) continue;
      const path = kind === 'mcp' ? target.config : kind === 'skill' ? target.skill : target.hooks;
      if (!path) continue;
      const action: SetupAction = { kind, path, field: field(target, kind), status: 'noop' };
      record.actions.push(action);
      try {
        if (
          client === 'claude' &&
          kind !== 'skill' &&
          ctx.env.CLAUDE_CONFIG_DIR &&
          absolute(ctx.env.CLAUDE_CONFIG_DIR) !== absolute(ctx.home + '/.claude')
        )
          throw new Conflict('CLAUDE_CONFIG_DIR 与默认用户配置不一致，请手动配置');
        const before = inspect(path);
        let change: Change | undefined;
        if (kind === 'mcp') {
          if (target.legacyConfig) {
            const old = inspect(target.legacyConfig);
            if (old.hash && hasLegacyEntry(old.text))
              throw new Conflict('Antigravity 旧配置已有 glasspipe，请确认迁移，未双写');
          }
          change = configChange(ctx, target, action, before);
        } else if (kind === 'hooks') {
          const text = before.hash === null ? '{}\n' : before.text;
          const edits = hookEdits(ctx, target, text);
          if (edits.length) {
            checkBusy(path);
            const after = spliceHooks(text, edits);
            if (hookEdits(ctx, target, after).length) throw new Conflict('新钩子校验失败');
            change = { target, action, before, after, hookEdits: edits };
          }
        } else {
          if (before.hash && before.hash !== hash) throw new Conflict('已有同名或用户修改过的 Skill');
          const alternate = client === 'cursor' ? shared : target.legacySkill;
          if (alternate) {
            const old = inspect(alternate);
            if (old.hash && old.hash !== hash) throw new Conflict('共享或旧版 Skill 内容不同，请先确认');
            if (
              !before.hash &&
              (old.hash === hash || result.changes.some((c) => c.action.path === alternate))
            )
              action.reason = 'shared';
          }
          if (!before.hash && !action.reason) change = { target, action, before, after: source };
        }
        if (change) {
          action.status = 'add';
          if (change.native) action.reason = 'claude mcp add --scope user --transport stdio';
          result.changes.push(change);
        }
      } catch (e) {
        action.status = 'conflict';
        action.reason = reason(e);
      }
    }
  }
  return result;
}
