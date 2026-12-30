import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { absolute, atomic, digest, read, type Snapshot } from './actions.js';
import type { Context, Target } from './detect.js';
import { hookEdits, spliceHooks } from './hooks.js';
import { parseObject, removeNative } from './jsonc.js';
import { checkBusy, editor, entry, field, validSkill, type Change } from './plan.js';
import { Conflict, Drift, reason, type ClientSetupResult, type SetupAction, type SetupClientId } from './types.js';

export interface RecordEntry {
  client: SetupClientId;
  kind: SetupAction['kind'];
  field: string;
  path: string;
  operation: 'create' | 'insert' | 'native';
  status: 'pending' | 'applied' | 'partial' | 'rolled_back' | 'undone' | 'failed';
  beforeHash: string | null;
  afterHash: string;
  spans?: { at: number; length: number }[];
  offset?: number;
  length?: number;
  dropGroup?: boolean;
  inverseHash?: string;
}
interface Receipt {
  schema: 1;
  tx: string;
  entries: RecordEntry[];
}
export function describe(change: Change): RecordEntry {
  const { action, before, after, insertion, target, native } = change;
  return {
    client: target.client,
    kind: action.kind,
    path: action.path,
    field: action.field,
    operation: native ? 'native' : before.hash === null ? 'create' : 'insert',
    status: 'pending',
    beforeHash: before.hash,
    afterHash: digest(after),
    offset: insertion?.at,
    length: insertion?.text.length,
    spans: change.hookEdits?.map(({ at, text }) => ({ at, length: text.length })),
    inverseHash: change.hookEdits ? digest(before.hash === null ? '{}\n' : before.text) : undefined,
  };
}

export function journal(ctx: Context, entries: RecordEntry[]) {
  const tx = randomUUID();
  const path = join(ctx.state, 'setup', tx, 'receipt.json');
  ctx.checkDestination(path);
  const receipt: Receipt = { schema: 1, tx, entries };
  let expected = read(path);
  if (expected.hash) throw new Conflict('回执已存在');
  return {
    path,
    save() {
      const data = JSON.stringify(receipt, null, 2) + '\n';
      atomic(path, expected, data, 0o600);
      expected = read(path);
      if (expected.hash !== digest(data)) throw new Conflict('回执在写入时发生变化');
    },
  };
}

function invalid(): never {
  throw new Conflict('无效的 setup 回执或非受管目标');
}
function load(ctx: Context) {
  const path = absolute(ctx.opts.undo!);
  const dir = join(ctx.state, 'setup');
  if (dirname(dirname(path)) !== dir) invalid();
  ctx.checkDestination(path);
  const original = read(path);
  if (!original.hash || (process.platform !== 'win32' && original.mode & 0o077)) invalid();
  const receipt = parseObject(original.text).value as Receipt;
  if (
    receipt.schema !== 1 ||
    typeof receipt.tx !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(receipt.tx) ||
    path !== join(dir, receipt.tx, 'receipt.json') ||
    !Array.isArray(receipt.entries)
  )
    invalid();
  const seen = new Set<string>();
  for (const item of receipt.entries) {
    const t = ctx.targets.find((t) => t.client === item?.client);
    if (
      !t ||
      !['mcp', 'skill', 'hooks'].includes(item.kind) ||
      (item.kind === 'hooks' && !t.hooks) ||
      item.field !== field(t, item.kind) ||
      item.path !== (item.kind === 'skill' ? t.skill : item.kind === 'hooks' ? t.hooks : t.config) ||
      seen.has(item.path) ||
      !['create', 'insert', 'native'].includes(item.operation) ||
      !['pending', 'applied', 'partial', 'rolled_back', 'undone', 'failed'].includes(item.status) ||
      !/^[a-f0-9]{64}$/.test(item.afterHash) ||
      (item.beforeHash !== null && !/^[a-f0-9]{64}$/.test(item.beforeHash))
    )
      invalid();
    ctx.checkDestination(item.path);
    seen.add(item.path);
  }
  return { receipt, path, original };
}

// All inverse operations derive from the verified *current* file. Neither
// receipts nor logs contain copies of user configuration or MCP secrets.
function inverse(ctx: Context, target: Target, item: RecordEntry, now: Snapshot): string | null {
  if (now.hash !== item.afterHash) throw new Conflict('写入后内容有变化，已跳过');
  if (item.kind === 'skill') {
    if (item.beforeHash !== null || item.operation !== 'create' || !validSkill(now.text)) invalid();
    return null;
  }
  checkBusy(item.path);
  if (item.kind === 'hooks') {
    const created = item.beforeHash === null;
    if (
      item.operation !== (created ? 'create' : 'insert') ||
      !Array.isArray(item.spans) ||
      !item.spans.length ||
      item.spans.length > 2
    )
      invalid();
    // Undo in reverse order so offsets are relative to the original file.
    let previous = now.text;
    for (const { at, length } of [...item.spans].reverse()) {
      if (
        !Number.isSafeInteger(at) ||
        !Number.isSafeInteger(length) ||
        at < 0 ||
        length < 1 ||
        at + length > previous.length
      )
        invalid();
      previous = previous.slice(0, at) + previous.slice(at + length);
    }
    if (
      digest(previous) !== item.inverseHash ||
      (created ? previous !== '{}\n' : item.inverseHash !== item.beforeHash)
    )
      invalid();
    const reproduces = (compact: boolean) =>
      spliceHooks(previous, hookEdits(ctx, target, previous, compact)) === now.text;
    if (!reproduces(false) && !reproduces(true)) invalid();
    return created ? null : previous;
  }
  const edit = editor(target),
    server = entry(ctx, target);
  if (edit(now.text, server)) invalid();
  if (item.operation === 'native') {
    if (target.client !== 'claude' || typeof item.dropGroup !== 'boolean') invalid();
    const previous = removeNative(now.text, item.dropGroup);
    if (digest(previous) !== item.inverseHash) invalid();
    if (item.beforeHash === null) {
      if (parseObject(previous).members!.size !== 0) invalid();
      return null;
    }
    return previous;
  }
  const created = item.operation === 'create';
  if (created !== (item.beforeHash === null)) invalid();
  const { offset, length } = item;
  if (
    offset === undefined ||
    length === undefined ||
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 1
  )
    invalid();
  const previous = now.text.slice(0, offset) + now.text.slice(offset + length);
  if (created ? previous !== (target.client === 'codex' ? '' : '{}\n') : digest(previous) !== item.beforeHash)
    invalid();
  const added = edit(previous, server);
  if (!added || added.at !== offset || added.text !== now.text.slice(offset, offset + length)) invalid();
  return created ? null : previous;
}
export function revert(ctx: Context, target: Target, item: RecordEntry, now: Snapshot) {
  atomic(item.path, now, inverse(ctx, target, item, now));
}

function undoReason(error: unknown, item: RecordEntry, changed: boolean) {
  const message = reason(error);
  if (item.kind !== 'hooks' || (!changed && !(error instanceof Drift))) return message;
  const group = item.client === 'agy' ? 'glasspipe' : 'hooks';
  const event = item.client === 'agy' ? 'PreInvocation' : 'UserPromptSubmit';
  return (
    `${message}；请手动核对 ${group}.Stop（… hook ${item.client} stop）` +
    `和 ${group}.${event}（… hook ${item.client} prompt），仅移除本次新增的命令，保留原有条目。`
  );
}

export function undoPlan(ctx: Context) {
  const { receipt, path, original } = load(ctx);
  const clients: ClientSetupResult[] = [];
  const steps: Array<{ action: SetupAction; item: RecordEntry; target: Target; now: Snapshot }> = [];
  for (const item of receipt.entries) {
    const target = ctx.targets.find((t) => t.client === item.client)!;
    let client = clients.find((c) => c.client === item.client);
    if (!client) {
      client = { client: item.client, detected: target.detected, status: 'noop', actions: [] };
      clients.push(client);
    }
    const action: SetupAction = { kind: item.kind, path: item.path, field: item.field, status: 'noop' };
    client.actions.push(action);
    if (item.status === 'partial' || item.status === 'pending') {
      action.status = 'skipped';
      action.reason = '无法证明原操作完整，请手动核对';
      continue;
    }
    if (item.status !== 'applied') continue;
    let now: Snapshot | undefined;
    try {
      now = read(item.path);
      inverse(ctx, target, item, now);
      action.status = 'undo';
      steps.unshift({ action, item, target, now });
    } catch (e) {
      action.status = 'skipped';
      action.reason = undoReason(e, item, now?.hash !== item.afterHash);
    }
  }
  return {
    clients,
    path,
    version: original.version,
    apply() {
      let expected = original;
      for (const { action, item, target, now } of steps) {
        try {
          revert(ctx, target, item, now);
          item.status = 'undone';
          action.status = 'undone';
        } catch (e) {
          action.status = 'skipped';
          action.reason = undoReason(e, item, false);
          continue;
        }
        const text = JSON.stringify(receipt, null, 2) + '\n';
        atomic(path, expected, text, 0o600);
        expected = read(path);
        if (expected.hash !== digest(text)) throw new Conflict('回执发生变化');
      }
    },
  };
}
