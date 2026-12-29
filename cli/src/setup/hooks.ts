import { isDeepStrictEqual } from 'node:util';
import type { Context, Target } from './detect.js';
import { parseObject } from './jsonc.js';
import { Conflict, type Insertion } from './types.js';

// Only the two launcher paths come from outside this module. Never interpolate
// payload data or expand shell variables in a user's install path.
function quote(arg: string) {
  if (/^[A-Za-z0-9_./:-]+$/.test(arg)) return arg;
  if (process.platform === 'win32') {
    if (/["%!`$]/.test(arg)) throw new Conflict('启动路径不适合用作钩子命令');
    return `"${arg}"`;
  }
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

const conflict = (): never => {
  throw new Conflict('已有不同的 glasspipe 钩子或钩子格式不受支持');
};

/** Return insertions in application order, never reserialize the user's JSONC. */
export function hookEdits(ctx: Context, target: Target, text: string): Insertion[] {
  const { launcherCommand, launcherArgs } = ctx.opts;
  const prefix = [launcherCommand, ...launcherArgs.slice(0, -1)].map(quote).join(' ');
  const command = (event: string) => ({
    type: 'command',
    command: `${prefix} hook ${target.client} ${event}`,
  });
  const root = parseObject(text);
  const insert = (at: number, fields: Record<string, unknown>, comma: boolean) => ({
    at: at + 1,
    text: JSON.stringify(fields).slice(1, -1) + (comma ? ',' : ''),
  });
  if (target.client === 'agy') {
    const group = { Stop: [command('stop')], PreInvocation: [command('prompt')] };
    const old = root.members!.get('glasspipe');
    if (!old) return [insert(root.start, { glasspipe: group }, !!root.members!.size)];
    if (!isDeepStrictEqual(old.node.value, group)) conflict();
    return [];
  }

  const group = root.members!.get('hooks')?.node;
  if (group && !group.members) conflict();
  const edits: Insertion[] = [];
  const missing: Record<string, unknown> = {};
  for (const [name, event] of [
    ['Stop', 'stop'],
    ['UserPromptSubmit', 'prompt'],
  ]) {
    const wanted = command(event);
    const entry = { hooks: [wanted] };
    const old = group?.members?.get(name)?.node;
    if (!old) {
      missing[name] = [entry];
      continue;
    }
    if (!Array.isArray(old.value)) return conflict();
    let found = false;
    for (const rule of old.value) {
      if (!rule || !Array.isArray(rule.hooks)) return conflict();
      for (const hook of rule.hooks) {
        if (typeof hook?.command !== 'string') continue;
        if (hook.command === wanted.command) {
          if (found || hook.type !== 'command' || rule.matcher || hook.async) conflict();
          found = true;
        } else if (hook.command.startsWith(`${prefix} hook `) || /\bglasspipe\b/i.test(hook.command))
          conflict();
      }
    }
    if (!found)
      edits.push({ at: old.start + 1, text: JSON.stringify(entry) + (old.value.length ? ',' : '') });
  }
  if (!group) return [insert(root.start, { hooks: missing }, !!root.members!.size)];
  if (Object.keys(missing).length) edits.push(insert(group.start, missing, !!group.members!.size));
  return edits.sort((a, b) => b.at - a.at);
}

export function spliceHooks(text: string, edits: Insertion[]) {
  for (const { at, text: addition } of edits) text = text.slice(0, at) + addition + text.slice(at);
  return text;
}
