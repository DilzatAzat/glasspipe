import type { MacroPhaseKind } from './types.js';

/**
 * A small shell lexer and classifier for the commands local AI sessions run. It does not
 * execute or expand anything; it only splits a command line into simple commands so each
 * one can be classified (explore / implement / verify / review / execute) on its own.
 *
 * Handled: single and double quotes, backslash escapes, `$(…)` and backticks (also inside
 * double quotes), `$((…))`, `<(…)`, `&&` `||` `;` `|` `&` newlines and `( )` groups,
 * `if` / `while` / `until` conditions, `for` / `case` headers, redirects with their file
 * targets (`>f`, `> f`, `>>f`, `&>f`) versus fd copies (`2>&1`, `>&-`), and heredocs
 * (only the body lines are skipped; pipes and redirects on the same line are kept).
 */

export interface Redirect {
  /** `>`, `>>`, `>|`, `&>`, `&>>`, `>&`, `<`, `<<`, `<<-`, `<<<`, `<&`, `<>`. */
  op: string;
  /** Explicit fd before the operator (`2` in `2>/dev/null`). */
  fd?: string;
  /** File, fd number or heredoc delimiter. */
  target: string;
}

export interface SimpleCommand {
  /** Words with quotes removed. Command substitutions read as "SUBST". */
  words: string[];
  redirects: Redirect[];
}

const MAX_DEPTH = 8;
const BLANK = new Set([' ', '\t', '\r']);
const META = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '<', '>', '(', ')']);
const REDIRECT_OPS = ['<<<', '<<-', '<<', '<>', '<&', '<', '>>', '>|', '>&', '>'];

/** Simple commands of a shell line, in order, then those from command substitutions. */
export function parseShell(text: string, depth = 0): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  const subs: string[] = [];
  const heredocs: Array<{ delim: string; strip: boolean }> = [];
  const n = text.length;
  let i = 0;
  let cur: SimpleCommand = { words: [], redirects: [] };

  const end = () => {
    if (cur.words.length || cur.redirects.length) out.push(cur);
    cur = { words: [], redirects: [] };
  };

  /** Index of the ")" closing the "(" at `open`, skipping quoted text; `n` when unclosed. */
  const closeParen = (open: number): number => {
    let level = 0;
    for (let j = open; j < n; j++) {
      const c = text[j];
      if (c === '\\') j += 1;
      else if (c === "'") {
        const k = text.indexOf("'", j + 1);
        j = k < 0 ? n : k;
      } else if (c === '"') {
        let k = j + 1;
        while (k < n && text[k] !== '"') k += text[k] === '\\' ? 2 : 1;
        j = k;
      } else if (c === '(') level += 1;
      else if (c === ')') {
        level -= 1;
        if (level === 0) return j;
      }
    }
    return n;
  };

  /** At "$(": records the inner command, returns its placeholder word. */
  const substitution = (): string => {
    if (text[i + 2] === '(') {
      // $(( arithmetic )): no command inside.
      const close = closeParen(i + 1);
      i = close + 1;
      return 'ARITH';
    }
    const close = closeParen(i + 1);
    subs.push(text.slice(i + 2, close));
    i = close + 1;
    return 'SUBST';
  };

  const backtick = (): string => {
    const close = text.indexOf('`', i + 1);
    const stop = close < 0 ? n : close;
    subs.push(text.slice(i + 1, stop));
    i = stop + 1;
    return 'SUBST';
  };

  /** One word from `i`, quotes removed; stops at an unquoted metacharacter. */
  const readWord = (): string => {
    let w = '';
    while (i < n) {
      const c = text[i];
      if (c === '\\') {
        if (text[i + 1] !== '\n') w += text[i + 1] ?? '';
        i += 2;
      } else if (c === "'") {
        const close = text.indexOf("'", i + 1);
        const stop = close < 0 ? n : close;
        w += text.slice(i + 1, stop);
        i = stop + 1;
      } else if (c === '"') {
        i += 1;
        while (i < n && text[i] !== '"') {
          const d = text[i];
          if (d === '\\' && i + 1 < n && '"\\$`\n'.includes(text[i + 1])) {
            if (text[i + 1] !== '\n') w += text[i + 1];
            i += 2;
          } else if (d === '$' && text[i + 1] === '(') w += substitution();
          else if (d === '`') w += backtick();
          else {
            w += d;
            i += 1;
          }
        }
        i += 1;
      } else if (c === '$' && text[i + 1] === '(') w += substitution();
      else if (c === '`') w += backtick();
      else if (META.has(c)) break;
      else {
        w += c;
        i += 1;
      }
    }
    return w;
  };

  const skipBlanks = () => {
    while (i < n && BLANK.has(text[i])) i += 1;
  };

  const redirect = (fd?: string) => {
    const op = REDIRECT_OPS.find((o) => text.startsWith(o, i))!;
    i += op.length;
    skipBlanks();
    const target = readWord();
    if (op === '<<' || op === '<<-') heredocs.push({ delim: target, strip: op === '<<-' });
    cur.redirects.push({ op, ...(fd ? { fd } : {}), target });
  };

  /** After a newline: skip the bodies of the heredocs opened on the line that just ended. */
  const skipHeredocBodies = () => {
    for (const { delim, strip } of heredocs) {
      while (i < n) {
        const eol = text.indexOf('\n', i);
        const line = text.slice(i, eol < 0 ? n : eol);
        i = eol < 0 ? n : eol + 1;
        const cmp = strip ? line.replace(/^\t+/, '') : line;
        if (cmp.trim() === delim) break;
      }
    }
    heredocs.length = 0;
  };

  while (i < n) {
    const c = text[i];
    if (BLANK.has(c)) {
      i += 1;
    } else if (c === '\n') {
      end();
      i += 1;
      if (heredocs.length) skipHeredocBodies();
    } else if (c === '#') {
      // A comment: only reached at the start of a word.
      while (i < n && text[i] !== '\n') i += 1;
    } else if (c === ';' || c === '(' || c === ')') {
      end();
      i += 1;
    } else if (c === '|') {
      end();
      i += text[i + 1] === '|' || text[i + 1] === '&' ? 2 : 1;
    } else if (c === '&') {
      if (text[i + 1] === '>') {
        const op = text[i + 2] === '>' ? '&>>' : '&>';
        i += op.length;
        skipBlanks();
        cur.redirects.push({ op, target: readWord() });
      } else {
        end();
        i += text[i + 1] === '&' ? 2 : 1;
      }
    } else if ((c === '<' || c === '>') && text[i + 1] === '(') {
      // Process substitution <(cmd) / >(cmd).
      const close = closeParen(i + 1);
      subs.push(text.slice(i + 2, close));
      i = close + 1;
      cur.words.push('SUBST');
    } else if (c === '<' || c === '>') {
      redirect();
    } else {
      const start = i;
      const word = readWord();
      // `2>file`, `2>&1`: an unquoted number right before the operator is its fd.
      if ((text[i] === '<' || text[i] === '>') && text[i + 1] !== '(' && /^\d+$/.test(text.slice(start, i))) redirect(word);
      else if (i === start) i += 1; // never stall on an unexpected character
      else cur.words.push(word);
    }
  }
  end();
  if (depth >= MAX_DEPTH) return out;
  return [...out, ...subs.flatMap((s) => parseShell(s, depth + 1))];
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** Words that open or continue a compound command; the command they introduce follows. */
const LEADING_KEYWORDS = new Set(['if', 'elif', 'while', 'until', 'then', 'do', 'else', '!', '{', 'time']);
/** Words that close a compound command (`done < list.txt`). */
const CLOSING_KEYWORDS = new Set(['done', 'fi', 'esac', '}']);
/** Headers that are not commands themselves. */
const HEADER_KEYWORDS = new Set(['for', 'select', 'case', 'function', 'in']);
/** Wrappers that run the next word as the command. */
const WRAPPERS = new Set(['sudo', 'env', 'npx', 'pnpm', 'yarn', 'bunx', 'uv', 'poetry', 'nohup', 'exec', 'nice', 'command', 'builtin']);

/** The command words of a simple command: keywords, assignments and wrappers removed. */
export function commandWords(words: string[]): string[] {
  const w = [...words];
  while (w.length && (LEADING_KEYWORDS.has(w[0]) || CLOSING_KEYWORDS.has(w[0]))) w.shift();
  if (w.length && HEADER_KEYWORDS.has(w[0])) return [];
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w.shift();
  while (w.length > 1) {
    if (w[0] === 'timeout') {
      w.shift();
      while (w.length > 1 && /^(-|\d)/.test(w[0])) w.shift();
      continue;
    }
    if (!WRAPPERS.has(w[0])) break;
    // Keep the package manager when its own command or options follow (pnpm -C web build).
    if (['pnpm', 'yarn'].includes(w[0]) && /^(run|test|build|lint|typecheck|exec|-)/.test(w[1] ?? '')) break;
    w.shift();
    // `env -i X=1 cmd`: options and assignments after the wrapper.
    while (w.length > 1 && (/^-/.test(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w.shift();
  }
  return w;
}

/** git global options that take the next word as their value (`git -C dir status`). */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);
/** npm / pnpm / yarn options before the command that take a value (`npm --prefix server run build`). */
const PM_VALUE_OPTS = new Set(['--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace', '-w']);

/**
 * Index of the first word after `start` that is not a global option. Options in `valueOpts`
 * consume the following word too; `--opt=value` and other flags consume only themselves.
 */
function skipOptions(words: string[], start: number, valueOpts: Set<string>): number {
  let i = start;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    i += !w.includes('=') && valueOpts.has(w) ? 2 : 1;
  }
  return i;
}

const READ_ONLY_EXE = new Set([
  'rg', 'grep', 'ag', 'ack', 'sed', 'cat', 'ls', 'head', 'tail', 'find', 'fd', 'nl', 'less', 'more', 'bat', 'wc',
  'tree', 'stat', 'file', 'jq', 'awk', 'diff', 'cut', 'sort', 'uniq', 'realpath', 'pwd', 'which', 'echo',
]);
/** Commands whose output redirected into a project file is a change to that file. */
const WRITER_EXE = new Set([...READ_ONLY_EXE, 'printf']);
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'blame', 'branch', 'rev-parse', 'ls-files', 'grep', 'remote', 'describe']);
const REVIEW_GIT = new Set(['add', 'commit', 'push', 'tag', 'merge', 'rebase', 'cherry-pick', 'worktree', 'checkout', 'switch', 'stash']);

/** Commands that only set things up (directories, env, output, conditions) and say nothing about the work. */
const NEUTRAL_EXE = new Set([
  'mkdir', 'echo', 'printf', 'true', 'false', ':', 'export', 'set', 'unset', 'cd', 'pushd', 'popd', 'sleep', 'clear',
  'touch', 'chmod', 'rm', 'trap', 'wait', 'exit', 'source', '.', 'date', 'whoami', 'uname', 'printenv', 'id',
  'hostname', 'basename', 'dirname', 'tput', 'type', 'read', 'test', '[', '[[', ']]', 'local', 'declare', 'shift', 'return', 'break', 'continue',
]);

/** Weight of a kind when several simple commands of one line disagree. */
const SEGMENT_WEIGHT: Record<MacroPhaseKind | 'neutral', number> = {
  implement: 6,
  verify: 5,
  review: 4,
  execute: 3,
  explore: 2,
  other: 1,
  neutral: 0,
};

/** Output written outside the project: temp files, /dev/null, $TMPDIR. */
function isScratch(target: string): boolean {
  return /^(\/tmp\/|\/dev\/|\/private\/tmp\/|\/private\/var\/folders\/|\/var\/folders\/|\$TMPDIR|\$\{TMPDIR)/.test(target) || target === '/dev/null';
}

/** File a redirect writes to, or null (input redirects, heredocs, fd copies like 2>&1). */
function writtenFile(r: Redirect): string | null {
  if (r.op === '>' || r.op === '>>' || r.op === '>|' || r.op === '&>' || r.op === '&>>') return r.target || null;
  if (r.op === '>&' && r.target && !/^(\d+|-)$/.test(r.target)) return r.target;
  return null;
}

function basename(word: string): string {
  return word.split('/').pop() ?? '';
}

/** Kind of one simple command. */
export function classifySimple(cmd: SimpleCommand): MacroPhaseKind | 'neutral' {
  const w = commandWords(cmd.words);
  const writes = cmd.redirects.map(writtenFile).filter((t): t is string => !!t);
  const projectWrites = writes.filter((t) => !isScratch(t));
  if (w.length === 0) return 'neutral';
  const exe = basename(w[0]);
  if (!exe || exe === 'SUBST' || exe === 'ARITH' || exe.startsWith('-')) return 'neutral';
  const sub = w[1] ?? '';
  const rest = w.slice(1).join(' ');
  if (exe === 'tee') {
    const targets = w.slice(1).filter((x) => !x.startsWith('-'));
    return targets.some((t) => !isScratch(t)) ? 'implement' : 'neutral';
  }
  if (WRITER_EXE.has(exe) && writes.length > 0) {
    // `cat > src/a.ts`, `echo x >> src/b.ts`: a change. Output only to scratch files is set-up.
    return projectWrites.length > 0 ? 'implement' : 'neutral';
  }
  // A script piped in on stdin (`python3 -`, `node -`, usually a heredoc): what it does is in
  // the script, which session summaries cut off. Neutral, so it follows its neighbours.
  if (/^(python3?|node|tsx|bash|sh|zsh|ruby|perl)$/.test(exe) && w.slice(1).every((x) => x.startsWith('-')) && w.includes('-')) return 'neutral';
  if (NEUTRAL_EXE.has(exe)) return 'neutral';
  if (exe === 'sed' && w.slice(1).some((x) => /^-i/.test(x) || x === '--in-place')) return 'implement';
  if (exe === 'git') {
    const gitSub = w[skipOptions(w, 1, GIT_VALUE_OPTS)] ?? '';
    if (READ_ONLY_GIT.has(gitSub)) return 'explore';
    if (REVIEW_GIT.has(gitSub)) return 'review';
    if (gitSub === 'apply') return 'implement';
    return 'execute';
  }
  if (READ_ONLY_EXE.has(exe)) return 'explore';
  // Build / test / check commands.
  if (/^(tsc|vitest|jest|mocha|pytest|playwright|eslint|prettier|ruff|mypy|cargo|go|gradle|mvn|make|tox|deno|bun)$/.test(exe)) {
    if (exe === 'cargo' || exe === 'go') return /^(build|test|check|vet|clippy)$/.test(sub) ? 'verify' : 'execute';
    if (exe === 'make' || exe === 'gradle' || exe === 'mvn') return /test|build|check|lint|verify|compile/.test(rest) || !sub ? 'verify' : 'execute';
    if (exe === 'deno' || exe === 'bun') return /^(test|check|lint)$/.test(sub) ? 'verify' : 'execute';
    return 'verify';
  }
  if (/^(npm|pnpm|yarn)$/.test(exe)) {
    // npm --prefix server run build, npm --prefix=server test, pnpm -C web build, yarn --cwd x lint
    const at = skipOptions(w, 1, PM_VALUE_OPTS);
    const cmd0 = w[at] ?? '';
    const script = cmd0 === 'run' || cmd0 === 'run-script' ? (w[skipOptions(w, at + 1, PM_VALUE_OPTS)] ?? '') : cmd0;
    return /^(build|test|typecheck|check|lint|e2e|verify|tsc|t)(:|$)/.test(script) ? 'verify' : 'execute';
  }
  if (/^(node|python3?|tsx|ts-node)$/.test(exe)) {
    // Test harnesses: *-it.mjs, *.test.*, *.spec.*, test_*.py, e2e scripts, smoke checks.
    if (/(-it|\.it|\.test|\.spec|_test|test_|e2e|smoke|check)[\w.-]*\.(m?[jt]s|cjs|py)\b|(^|\/)(tests?|e2e)\//.test(rest)) return 'verify';
    if (/(^|\s)-m\s+(pytest|unittest)\b/.test(rest)) return 'verify';
    if (/^(-e|-c|--eval|-I)$/.test(sub)) return 'explore';
    return 'execute';
  }
  if (/^(curl|wget|http|httpie)$/.test(exe)) return 'verify';
  return 'execute';
}

function stripLabel(line: string): string {
  return line.replace(/^\s*执行\s+/, '');
}

/** Simple commands of a line as text (for tests and troubleshooting). */
export function splitCommands(line: string): string[] {
  return parseShell(stripLabel(line))
    .map((c) => ({ ...c, words: commandWords(c.words).length ? c.words.filter((w, i) => i >= c.words.indexOf(commandWords(c.words)[0])) : [] }))
    .filter((c) => c.words.length > 0)
    .map((c) => [...c.words, ...c.redirects.map((r) => `${r.fd ?? ''}${r.op}${r.target}`)].join(' '));
}

/**
 * Kind of one shell line. Each simple command is classified on its own and the line takes
 * the weightiest kind (implement > verify > review > execute > explore). Set-up commands
 * (mkdir, echo, export, a `cat > /tmp/x` scratch file…) are neutral: a line made only of
 * them is "other", which then follows its neighbouring steps.
 */
export function classifyCommand(cmd: string): MacroPhaseKind {
  let best: MacroPhaseKind | 'neutral' = 'neutral';
  for (const part of parseShell(stripLabel(cmd))) {
    const k = classifySimple(part);
    if (SEGMENT_WEIGHT[k] > SEGMENT_WEIGHT[best]) best = k;
  }
  return best === 'neutral' ? 'other' : best;
}

/** True when a line builds or tests the project (not a curl or a map check). */
export function isBuildOrTest(cmd: string): boolean {
  return parseShell(stripLabel(cmd)).some((c) => {
    if (classifySimple(c) !== 'verify') return false;
    const exe = basename(commandWords(c.words)[0] ?? '');
    return !/^(curl|wget|http|httpie)$/.test(exe);
  });
}
