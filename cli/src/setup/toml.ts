import { Conflict, type Insertion, type ServerEntry } from './types.js';

// Conservative TOML reader for Codex configuration. Unsupported syntax is a
// conflict, never a reason to skip validation and append another table.
class Table extends Map<string, unknown> {
  inlineStart?: number;
  kind: 'implicit' | 'explicit' | 'dotted' | 'inline' = 'implicit';
}
class TableList {
  latest = new Table();
}
const fail = (): never => {
  throw new Conflict('TOML 语法损坏、键重复或结构不受支持');
};

function parse(source: string) {
  const text = source.replace(/\r\n/g, '\n');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) fail();
  let i = 0;
  const root = new Table();
  let section = root;
  const peek = () => text[i];
  function space() {
    while (peek() === ' ' || peek() === '\t') i++;
  }
  function comment() {
    if (peek() === '#') while (i < text.length && peek() !== '\n') i++;
  }
  function lines() {
    space();
    comment();
    while (peek() === '\n') {
      i++;
      space();
      comment();
    }
  }
  function expect(ch: string) {
    if (text[i++] !== ch) fail();
  }
  function quoted(allowMultiline = false): string {
    const quote = text[i++];
    const multiline = allowMultiline && text.startsWith(quote.repeat(2), i);
    if (multiline) {
      i += 2;
      if (peek() === '\n') i++;
    }
    let value = '';
    while (i < text.length) {
      const c = text[i++];
      if (c === quote) {
        if (!multiline) return value;
        if (text.startsWith(quote.repeat(2), i)) {
          i += 2;
          for (let extra = 0; extra < 2 && peek() === quote; extra++, i++) value += quote;
          return value;
        }
      }
      if (c === '\n' && !multiline) fail();
      if (c !== '\\' || quote === "'") {
        value += c;
        continue;
      }
      if (multiline && /[ \t\n]/.test(peek())) {
        space();
        expect('\n');
        while (i < text.length && /[ \t\n]/.test(peek())) i++;
        continue;
      }
      const escape = text[i++];
      const size = escape === 'U' ? 8 : escape === 'u' ? 4 : 0;
      if (size) {
        const hex = text.slice(i, i + size);
        const code = parseInt(hex, 16);
        if (
          hex.length !== size ||
          /[^0-9A-Fa-f]/.test(hex) ||
          code > 0x10ffff ||
          (code >= 0xd800 && code <= 0xdfff)
        )
          fail();
        i += size;
        value += String.fromCodePoint(code);
      } else {
        if (!'btnfr"\\'.includes(escape)) fail();
        value += JSON.parse(`"\\${escape}"`);
      }
    }
    return fail();
  }
  function keys() {
    const path: string[] = [];
    do {
      if (path.length) i++;
      space();
      if (peek() === '"' || peek() === "'") path.push(quoted());
      else {
        const start = i;
        while (i < text.length && /[A-Za-z0-9_-]/.test(peek())) i++;
        if (i === start) fail();
        path.push(text.slice(start, i));
      }
      space();
    } while (peek() === '.');
    return path;
  }
  function parent(table: Table, path: string[], dotted: boolean) {
    for (const k of path) {
      if (!table.has(k)) table.set(k, new Table());
      let child = table.get(k);
      if (child instanceof TableList && !dotted) child = child.latest;
      if (!(child instanceof Table) || child.kind === 'inline') return fail();
      if (dotted) {
        if (child.kind === 'explicit') fail();
        child.kind = 'dotted';
      }
      table = child;
    }
    return table;
  }
  function pair(table: Table, depth: number) {
    const path = keys(),
      key = path.pop()!;
    const t = parent(table, path, true);
    if (t.has(key)) fail();
    expect('=');
    space();
    t.set(key, value(depth));
  }
  function value(depth: number): unknown {
    if (depth > 96) fail();
    if (peek() === '"' || peek() === "'") return quoted(true);
    if (peek() === '[') {
      const array: unknown[] = [];
      i++;
      lines();
      while (peek() !== ']') {
        array.push(value(depth + 1));
        lines();
        if (peek() === ']') break;
        expect(',');
        lines();
      }
      i++;
      return array;
    }
    if (peek() === '{') {
      const result = new Table();
      result.kind = 'inline';
      result.inlineStart = ++i;
      space();
      if (peek() !== '}')
        while (true) {
          pair(result, depth + 1);
          space();
          if (peek() === '}') break;
          expect(',');
          space();
        }
      i++;
      return result;
    }
    const start = i;
    while (i < text.length && !/[ \t\n,#\]}]/.test(peek())) i++;
    const token = text.slice(start, i);
    if (/^(?:true|false|[+-]?(?:inf|nan))$/.test(token)) return Symbol();
    if (
      /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[Ee][+-]?\d(?:_?\d)*)?$/.test(token) ||
      /^0(?:x[\da-fA-F](?:_?[\da-fA-F])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)$/.test(token)
    )
      return Symbol();
    return fail();
  }
  function header() {
    i++;
    const list = peek() === '[';
    if (list) i++;
    const path = keys(),
      key = path.pop()!;
    expect(']');
    if (list) expect(']');
    const table = parent(root, path, false);
    if (list) {
      const group = table.get(key) ?? new TableList();
      if (!(group instanceof TableList)) return fail();
      group.latest = new Table();
      table.set(key, group);
      section = group.latest;
    } else {
      const entry = table.get(key) ?? new Table();
      if (!(entry instanceof Table) || entry.kind !== 'implicit') return fail();
      table.set(key, entry);
      section = entry;
    }
    section.kind = 'explicit';
  }
  lines();
  while (i < text.length) {
    if (peek() === '[') header();
    else pair(section, 0);
    space();
    comment();
    if (i < text.length && peek() !== '\n') fail();
    lines();
  }
  return root;
}

export function tomlEdit(text: string, entry: ServerEntry): Insertion | undefined {
  const group = parse(text).get('mcp_servers');
  if (group !== undefined && !(group instanceof Table)) return fail();
  const server = group?.get('glasspipe');
  if (server !== undefined) {
    const args = server instanceof Table && server.get('args');
    if (
      !(server instanceof Table) ||
      server.size !== 2 ||
      server.get('command') !== entry.command ||
      !Array.isArray(args) ||
      args.length !== entry.args.length ||
      args.some((v, i) => v !== entry.args[i])
    ) {
      throw new Conflict('已有不同的 glasspipe MCP 配置');
    }
    return;
  }
  if (group?.kind === 'inline') {
    // The parser normalizes CRLF for tokenization, not for source edits.
    let at = 0;
    for (let n = 0; n < group.inlineStart!; n++) at += text.startsWith('\r\n', at) ? 2 : 1;
    const fields = `command = ${JSON.stringify(entry.command)}, args = ${JSON.stringify(entry.args)}`;
    return { at, text: ` glasspipe = { ${fields} }${group.size ? ',' : ' '}` };
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const prefix = !text || text.endsWith('\n') ? '' : newline;
  const fields = [
    '[mcp_servers.glasspipe]',
    `command = ${JSON.stringify(entry.command)}`,
    `args = ${JSON.stringify(entry.args)}`,
    '',
  ];
  return { at: text.length, text: prefix + fields.join(newline) };
}
