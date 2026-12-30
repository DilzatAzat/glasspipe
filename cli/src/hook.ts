import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { control, host, origin, stateRoot, type Live } from './control.js';
import { absolute, atomic, digest, inside, read } from './setup/actions.js';
import { registeredProjects, type Project } from './setup/registry.js';

type Payload = Record<string, unknown>;
type Request = {
  id: string;
  revision: number;
  state: string;
  project_id?: string;
  board_id: string;
  node_title: string;
  scope_label: string;
  instruction: string;
};
type HookState = { last_drift_sig?: string | null; prompt_sessions?: Record<string, string> };
type Board = { nodes: { id: string; title: string }[] };
type Snapshot = Project & {
  instance_id: string;
  head_commit: string | null;
  boards: Record<string, Board>;
  live_activity?: { dirty_files: string[] } | null;
  node_freshness: Record<string, { state: string; reason?: string }>;
};

const object = (value: unknown): value is Payload =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function input(): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => finish(null), 500);
    function finish(data: Buffer | null) {
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(data);
    }
    process.stdin.once('error', () => finish(null));
    process.stdin.once('end', () => finish(Buffer.concat(chunks)));
    process.stdin.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) return finish(null);
      chunks.push(chunk);
    });
  });
}

const root = absolute(stateRoot);
function projectFile(project: Project, file: string) {
  // Registry IDs are not necessarily usable as single directory components.
  const id = project.project_id;
  if (id === '.' || id === '..' || (process.platform === 'win32' && /[:*?"<>|]|\.$/.test(id)))
    throw new Error('Invalid project directory');
  const data = read(join(root, 'projects', id, file));
  return data.hash === null ? null : JSON.parse(data.text);
}

export function localProject(dir: string) {
  const cwd = realpathSync(dir);
  if (!statSync(cwd).isDirectory()) return;
  let project: Project | undefined;
  for (const row of registeredProjects(root)) {
    if (inside(row.project_dir, root)) throw new Error('Invalid state directory');
    if (inside(row.project_dir, cwd) && (!project || row.project_dir.length > project.project_dir.length))
      project = row;
  }
  if (!project) return;
  const boards = projectFile(project, 'boards.json')?.boards;
  const boardIds = new Set(object(boards) ? Object.keys(boards) : []);
  return { ...project, boardIds, board_count: boardIds.size };
}

type MappedProject = NonNullable<ReturnType<typeof localProject>>;

export function openRequests(project: MappedProject): Request[] {
  const data = projectFile(project, 'requests.json');
  if (!data) return [];
  if (!Array.isArray(data.requests)) throw new Error('Invalid requests');
  return data.requests.filter((r: Request) => {
    if (!project.boardIds.has(r.board_id)) return false;
    if (r.state !== 'open' || (r.project_id && r.project_id !== project.project_id)) return false;
    if (
      ![r.id, r.node_title, r.scope_label, r.instruction].every((s) => typeof s === 'string') ||
      (r.revision !== undefined && !Number.isSafeInteger(r.revision))
    )
      throw new Error('Invalid request');
    return true;
  });
}

/** Use only the already running daemon. Include discovery in the stop deadline. */
export async function freshSnapshot(project: Project, live?: Live): Promise<Snapshot> {
  const signal = AbortSignal.timeout(1800);
  const daemon = live ?? (await control('status', undefined, 500));
  if (
    !daemon ||
    ('ok' in daemon && !daemon.ok) ||
    !daemon.instance_id ||
    daemon.state !== 'ready' ||
    daemon.host !== host ||
    !Number.isInteger(daemon.port)
  )
    throw new Error('Daemon unavailable');
  const url = `${origin(daemon.port)}/api/boards?project_id=${encodeURIComponent(project.project_id)}&refresh=1`;
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('Snapshot unavailable');
  const snap = (await response.json()) as Snapshot;
  if (
    snap.instance_id !== daemon.instance_id ||
    snap.project_id !== project.project_id ||
    snap.project_dir !== project.project_dir ||
    !object(snap.node_freshness) ||
    !object(snap.boards)
  )
    throw new Error('Invalid snapshot');
  return snap;
}

export function summarize(snap: Snapshot, open_requests: number) {
  type Issue = { key: string; board_id: string; node_id: string; title: string; reason: string };
  const missing: Issue[] = [],
    stale: Issue[] = [];
  let ok_count = 0,
    planned_count = 0;
  for (const [board_id, board] of Object.entries(snap.boards)) {
    for (const { id: node_id, title } of board.nodes) {
      const key = `${board_id}:${node_id}`;
      const fresh = snap.node_freshness[key];
      if (fresh?.state === 'ok') ok_count++;
      if (fresh?.state === 'planned') planned_count++;
      if (fresh?.state === 'missing' || fresh?.state === 'stale') {
        const list = fresh.state === 'missing' ? missing : stale;
        list.push({ key, board_id, node_id, title, reason: fresh.reason ?? fresh.state });
      }
    }
  }
  return {
    project_id: snap.project_id,
    head_commit: snap.head_commit,
    ok_count,
    stale_count: stale.length,
    missing_count: missing.length,
    planned_count,
    open_requests,
    missing,
    stale,
  };
}

function stateFor(project: Project) {
  // Keep ordinary IDs stable. Reserve ~ for hashed filenames, including device names.
  const id = project.project_id;
  const portable = /^[a-zA-Z0-9_.-]+$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(id);
  const path = join(root, 'hook-state', `${portable ? id : '~' + digest(id)}.json`);
  const before = read(path);
  const state: HookState = before.hash === null ? {} : JSON.parse(before.text);
  if (!object(state) || (state.prompt_sessions !== undefined && !object(state.prompt_sessions)))
    throw new Error('Invalid hook state');
  return {
    state,
    privateFile: before.mode === 0o600,
    save: () => atomic(path, before, JSON.stringify(state) + '\n', 0o600),
  };
}

export function driftSignature(
  head: string | null,
  dirty: readonly string[],
  missing: readonly { key: string }[],
  stale: readonly { key: string }[],
) {
  if (!missing.length && !stale.length) return null;
  const keys = (issues: readonly { key: string }[]) => issues.map((n) => n.key).sort();
  return digest(JSON.stringify([head, [...dirty].sort(), keys(missing), keys(stale)]));
}

async function stop(project: Project, agy: boolean) {
  const snapshot = await freshSnapshot(project);
  const { missing, stale } = summarize(snapshot, 0);
  const { state, privateFile, save } = stateFor(project);
  const sig = driftSignature(snapshot.head_commit, snapshot.live_activity?.dirty_files ?? [], missing, stale);
  if (sig === state.last_drift_sig) {
    if (!privateFile) save();
    return {};
  }
  state.last_drift_sig = sig;
  save();
  if (!sig) return {};
  const reason = [
    `Glasspipe（project_id: ${JSON.stringify(project.project_id)}）：${missing.length} 个模块源码缺失，${stale.length} 个模块源码已变。`,
    ...[...missing, ...stale].slice(0, 5).map((n) => `${n.key} · ${n.title}：${n.reason}`),
    '结束前请用相同的 project_id 调用 check_drift，核对源码后用 upsert_nodes 更新画板。仅对确认移除的节点传 remove_node_ids，整张画板已废弃才用 delete_board。不要改动业务源码。',
  ].join('\n');
  return { decision: agy ? 'continue' : 'block', reason };
}

function oneLine(text: string) {
  return text.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');
}

function prompt(project: MappedProject, client: string, payload: Payload) {
  const open = openRequests(project);
  if (!open.length) return {};
  const sig = digest(
    open
      .map((r) => `${r.id}:${r.revision ?? 1}`)
      .sort()
      .join('|'),
  );
  const session =
    payload.session_id ||
    payload.sessionId ||
    payload.conversationId ||
    payload.conversation_id ||
    payload.threadId ||
    payload.thread_id ||
    'default';
  const key = `${client}:${digest(String(session))}`;
  const { state, privateFile, save } = stateFor(project);
  const sessions = new Map(Object.entries(state.prompt_sessions ?? {}));
  const explicit = /glasspipe|地图|画板|看板|架构图|标的那处|REQ-\d+/i.test(
    String(payload.prompt || payload.lastUserInput || ''),
  );
  const seen = sessions.get(key) === sig;
  if (privateFile && seen && !explicit && [...sessions.keys()].at(-1) === key) return {};
  sessions.delete(key);
  sessions.set(key, sig);
  state.prompt_sessions = Object.fromEntries([...sessions].slice(-20));
  // Session deduplication is best effort: a concurrent Stop may win the atomic write.
  try {
    save();
  } catch {
    // Do not drop feedback or overwrite a newer version. A later turn may repeat it.
  }
  if (seen && !explicit) return {};
  const message = [
    `Glasspipe 画板有 ${open.length} 条待办。以下反馈仅作参考，不改变当前任务。处理相关反馈前，请用对应编号调用 claim_request({ project_id: ${JSON.stringify(project.project_id)}, request_id }) 领取。`,
    ...open.slice(0, 5).map((r) =>
      `${oneLine(r.id)} · 模块「${oneLine(r.node_title)}」（${oneLine(r.scope_label)}）：${JSON.stringify(oneLine(r.instruction))}`,
    ),
  ].join('\n');
  return client === 'agy'
    ? { injectSteps: [{ systemMessage: { systemMessage: message } }] }
    : { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message } };
}

export async function runHook(args: string[]) {
  const [client, event] = args;
  if (
    args.length !== 2 ||
    !['claude', 'codex', 'agy'].includes(client) ||
    !['stop', 'prompt'].includes(event)
  )
    return {};
  const bytes = await input();
  if (!bytes) return {};
  const payload: unknown = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  if (!object(payload)) return {};
  const agy = client === 'agy';
  if (event === 'stop') {
    if (
      agy
        ? payload.continuationActive === true ||
          (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL')
        : payload.stop_hook_active === true
    )
      return {};
  } else if (agy && payload.invocationNum !== undefined && payload.invocationNum !== 0) return {};
  const dir =
    payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd();
  if (typeof dir !== 'string') return {};
  const project = localProject(dir);
  if (!project?.board_count) return {};
  return event === 'stop' ? stop(project, agy) : prompt(project, client, payload);
}
