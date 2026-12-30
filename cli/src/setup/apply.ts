import { execFile } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { atomic, digest, read, restoreMode, unchanged, type Snapshot } from './actions.js';
import type { Context } from './detect.js';
import { jsonEdit, parseObject, removeNative } from './jsonc.js';
import { checkBusy, entry, plan, type Change, type Plan } from './plan.js';
import { describe, journal, revert, type RecordEntry } from './receipt.js';
import { Conflict, Drift, reason } from './types.js';

async function nativeAdd(ctx: Context, change: Change, item: RecordEntry) {
  const { opts, home, env } = ctx;
  const args = [
    'mcp',
    'add',
    '--scope',
    'user',
    '--transport',
    'stdio',
    'glasspipe',
    '--',
    opts.launcherCommand,
    ...opts.launcherArgs,
  ];
  const cmd = change.native!;
  item.status = 'partial';
  let ok = false;
  try {
    ok = opts.execCommand
      ? (await opts.execCommand(cmd, args, env)).code === 0
      : await new Promise<boolean>((resolve) => {
          execFile(
            cmd,
            args,
            { cwd: home, env, shell: false, timeout: 15000, maxBuffer: 256 * 1024 },
            (error) => resolve(!error),
          );
        });
  } catch {
    /* Do not leak the CLI's stderr or blindly replay a mutation. */
  }
  const now = read(item.path);
  if (now.hash === item.beforeHash) {
    item.status = 'failed';
    throw new Conflict('Claude 未添加 MCP，请检查客户端后重试');
  }
  // Side effects outside the new member cannot safely be attributed to us.
  item.afterHash = now.hash ?? item.afterHash;
  const original = parseObject(change.before.text || '{}');
  item.dropGroup = !original.members!.has('mcpServers');
  if (jsonEdit(now.text, entry(ctx, change.target))) throw new Conflict('Claude 未写入预期配置');
  const inverse = removeNative(now.text, item.dropGroup);
  if (!isDeepStrictEqual(original.value, parseObject(inverse).value))
    throw new Conflict('Claude 同时更改了其他字段，请手动核对');
  item.inverseHash = digest(inverse);
  item.status = 'applied';
  restoreMode(item.path, now, change.before.mode);
  if (!ok) throw new Conflict('Claude 命令返回失败');
}

function validate(files: Map<string, Snapshot>) {
  for (const [path, snapshot] of files) unchanged(path, snapshot);
}
export function conflicts(p: Plan) {
  return p.clients.some((c) => c.actions.some((a) => a.status === 'conflict'));
}

// Refresh only already approved destinations. A newly discovered client or
// extra operation always requires a new user decision, even in auto mode.
export async function apply(ctx: Context, source: string, approved: Plan) {
  let p = approved;
  for (let attempt = 0; ; attempt++) {
    try {
      validate(p.dependencies);
      break;
    } catch (e) {
      if (!(e instanceof Drift) || attempt === 2) throw e;
      p = plan(ctx, source);
      if (conflicts(p)) return { clients: p.clients };
      if (
        p.changes.some(
          (c) => !approved.changes.some((a) => a.action.path === c.action.path && a.native === c.native),
        )
      ) {
        throw new Conflict('计划出现未确认的变更，请重新运行 setup');
      }
    }
  }
  if (!p.changes.length) return { clients: p.clients };
  const records = p.changes.map(describe);
  const log = journal(ctx, records);
  log.save();
  let index = 0;
  // After a write, drift is no longer safe to replan: stop and compensate
  // only proven writes, in reverse order. Native operations are never retried.
  try {
    for (const [n, change] of p.changes.entries()) {
      index = n;
      const item = records[n];
      validate(p.dependencies);
      if (change.action.kind !== 'skill') checkBusy(item.path);
      if (change.native) await nativeAdd(ctx, change, item);
      else {
        atomic(item.path, change.before, change.after, change.before.mode, () => {
          item.status = 'applied';
        });
      }
      const verified = read(item.path);
      if (verified.hash !== item.afterHash) throw new Drift();
      p.dependencies.set(item.path, verified);
      change.action.status = 'applied';
      log.save();
    }
    validate(p.dependencies);
  } catch (error) {
    for (let n = records.length - 1; n >= 0; n--) {
      const item = records[n],
        { action, target } = p.changes[n];
      if (item.status === 'applied') {
        try {
          revert(ctx, target, item, read(item.path));
          item.status = 'rolled_back';
          action.status = 'rolled_back';
        } catch {
          item.status = 'partial';
          action.status = 'partial';
          action.reason = '文件已变化，未回滚，请核对';
        }
      } else if (item.status === 'partial') action.status = 'partial';
      else {
        item.status = 'failed';
        action.status = n === index ? 'error' : 'skipped';
      }
      if (n === index) action.reason = reason(error);
    }
    log.save();
    return { clients: p.clients, receiptPath: log.path, failure: reason(error) };
  }
  return { clients: p.clients, receiptPath: log.path };
}
