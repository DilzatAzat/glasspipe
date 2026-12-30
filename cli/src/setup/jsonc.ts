import { isDeepStrictEqual } from 'node:util';
import { Conflict, type Insertion, type ServerEntry } from './types.js';

interface Member {
  start: number;
  end: number;
  comma?: number;
  node: Node;
}
interface Node {
  start: number;
  value: unknown;
  members?: Map<string, Member>;
}
const fail = (): never => {
  throw new Conflict('JSON/JSONC 语法损坏、键重复或结构不受支持');
};

// Track source spans, not just values: JSON.parse drops duplicate keys and cannot
// preserve the comments, line endings and whitespace around unrelated settings.
export function parseObject(text: string) {
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  function trivia() {
    while (i < text.length) {
      if (/[ \t\r\n]/.test(text[i])) i++;
      else if (text.startsWith('//', i)) {
        while (i < text.length && !/[\r\n]/.test(text[i])) i++;
      } else if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2);
        if (end < 0) fail();
        i = end + 2;
      } else break;
    }
  }
  function string(): string {
    const start = i;
    if (text[i++] !== '"') fail();
    while (i < text.length) {
      if (text[i] === '\\') i += 2;
      else if (text[i++] === '"') {
        try {
          return JSON.parse(text.slice(start, i));
        } catch {
          fail();
        }
      }
    }
    return fail();
  }
  function read(depth: number): Node {
    if (depth > 128) fail();
    trivia();
    const start = i;
    if (text[i] === '"') return { start, value: string() };
    if (text[i] !== '[' && text[i] !== '{') {
      const token = /(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
      token.lastIndex = i;
      const match = token.exec(text);
      if (!match) return fail();
      i = token.lastIndex;
      return { start, value: JSON.parse(match[0]) };
    }
    const object = text[i++] === '{',
      close = object ? '}' : ']';
    const members = new Map<string, Member>(),
      list: unknown[] = [];
    trivia();
    while (text[i] !== close) {
      const pos = i;
      const key = object ? string() : '';
      if (object) {
        trivia();
        if (members.has(key) || text[i++] !== ':') fail();
      }
      const node = read(depth + 1);
      const field: Member = { start: pos, end: i, node };
      if (object) members.set(key, field);
      else list.push(node.value);
      trivia();
      if (text[i] === close) break;
      if (text[i] !== ',') fail();
      field.comma = i++;
      trivia();
    }
    i++;
    return object
      ? { start, members, value: Object.fromEntries([...members].map(([k, v]) => [k, v.node.value])) }
      : { start, value: list };
  }
  const root = read(0);
  trivia();
  if (i !== text.length || !root.members) fail();
  return root;
}

function servers(root: Node) {
  const group = root.members!.get('mcpServers')?.node;
  if (group && !group.members) fail();
  return group;
}
export function hasLegacyEntry(text: string) {
  return !!servers(parseObject(text))?.members!.has('glasspipe');
}
export function jsonStyle(text: string) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? '  ';
  return { newline, indent };
}
export function jsonEdit(text: string, entry: ServerEntry): Insertion | undefined {
  const root = parseObject(text),
    group = servers(root);
  const old = group?.members!.get('glasspipe');
  if (old) {
    // Native Claude may materialize omitted defaults. Compare a copy only:
    // receipts and undo must continue to verify the exact bytes on disk.
    if (!old.node.members) fail();
    const actual = { ...(old.node.value as Record<string, unknown>) };
    for (const key of ['env', 'headers']) {
      if (isDeepStrictEqual(actual[key], {})) delete actual[key];
    }
    if (!isDeepStrictEqual(actual, entry)) throw new Conflict('已有不同的 glasspipe MCP 配置');
    return;
  }
  const parent = group ?? root;
  const { newline, indent } = jsonStyle(text);
  const base = group ? indent : '';
  const key = group ? 'glasspipe' : 'mcpServers';
  const value = group ? entry : { glasspipe: entry };
  const formatted = JSON.stringify(value, null, indent).replace(/\n/g, newline + base + indent);
  const tail = parent.members!.size ? ',' : newline + base;
  return { at: parent.start + 1, text: `${newline}${base}${indent}"${key}": ${formatted}${tail}` };
}

// Native Claude may reformat JSON. Remove just the new member, never restore
// an old file copy. Callers verify the remaining data against the original.
export function removeNative(text: string, dropGroup: boolean) {
  const root = parseObject(text),
    group = servers(root);
  if (!group || !group.members!.has('glasspipe') || (dropGroup && group.members!.size !== 1)) return fail();
  const members = (dropGroup ? root : group).members!;
  const field = members.get(dropGroup ? 'mcpServers' : 'glasspipe')!;
  const entries = [...members.values()];
  const prev = entries[entries.indexOf(field) - 1];
  const start = field.comma === undefined ? (prev?.comma ?? field.start) : field.start;
  const end = field.comma === undefined ? field.end : field.comma + 1;
  return text.slice(0, start) + text.slice(end);
}
