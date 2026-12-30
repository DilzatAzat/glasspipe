import { inspect } from './control.js';
import { freshSnapshot, localProject, openRequests, summarize } from './hook.js';
import { codexHooksNote, runSetupCommand, type SetupCommandOptions } from './setup/index.js';

// A setup preview is read-only. Plan Cursor separately: a Skill that Codex
// *would* install is not yet a shared Skill that Cursor can use today.
async function clientStatus(options: SetupCommandOptions, steps: string[]) {
  const preview = await runSetupCommand({ ...options, dryRun: true });
  if (preview.exitCode) steps.push(preview.summary);
  else if (!preview.clients.length) steps.push('安装 AI 客户端后运行 glasspipe setup。');
  const clients = [];
  for (const detected of preview.clients) {
    const { client } = detected;
    const actions =
      client === 'cursor'
        ? (await runSetupCommand({ ...options, clients: [client], dryRun: true })).clients[0]?.actions
        : detected.actions;
    const status = (kind: 'mcp' | 'skill' | 'hooks') => {
      const action = actions?.find((a) => a.kind === kind);
      if (!action) return 'n/a';
      if (action.status === 'noop') return 'ok';
      return action.status === 'add' ? 'missing' : 'conflict';
    };
    const hooks = status('hooks');
    const note = client === 'codex' && hooks === 'ok' ? codexHooksNote : undefined;
    if (note) steps.push(note);
    clients.push({ client, mcp: status('mcp'), skill: status('skill'), hooks, ...(note && { hooks_note: note }) });
  }
  return clients;
}

export async function diagnose(
  command: 'doctor' | 'drift',
  dir: string,
  port: number | undefined,
  options: SetupCommandOptions,
) {
  const steps: string[] = [];
  const info = await inspect();
  const running = info.status === 'running' && info.live.state === 'ready' ? info.live : undefined;
  const mismatch = running && port !== undefined && port !== running.port;
  const live = mismatch ? undefined : running;
  if (mismatch) steps.push(`指定端口 ${port} 与运行中服务的实际端口 ${running.port} 不一致，请核对 --port。`);
  else if (!live)
    steps.push(
      info.status === 'running' || info.status === 'conflict'
        ? '运行 glasspipe status 核对实例和端口。'
        : '在项目目录运行 glasspipe --no-open 启动服务。',
    );
  let local: ReturnType<typeof localProject>;
  let drift: ReturnType<typeof summarize> | undefined;
  let open = 0;
  try {
    local = localProject(dir);
    if (!local) steps.push('在项目目录运行 glasspipe 登记项目。');
    else {
      open = openRequests(local).length;
      if (live && local.board_count) {
        const snap = await freshSnapshot(local, live);
        local.board_count = Object.keys(snap.boards).length;
        if (local.board_count) drift = summarize(snap, open);
        if (drift?.missing_count || drift?.stale_count)
          steps.push('请 AI 用 Glasspipe check_drift 核对源码并更新画板。');
      }
      if (!local.board_count) steps.push('请 AI 用 Glasspipe map_project 绘制第一张画板。');
    }
  } catch {
    steps.push('检查目录和项目状态文件是否可读，然后重试 glasspipe drift。');
  }
  if (command === 'drift') {
    if (!drift)
      return {
        code: 3,
        data: { project_id: local?.project_id ?? null, error: steps.join(' ') },
        text: steps.join(' '),
      };
    const issues = [...drift.missing, ...drift.stale];
    const text = [
      `${drift.project_id} · HEAD ${drift.head_commit ?? '—'} · 正常 ${drift.ok_count} · 源码缺失 ${drift.missing_count} · 源码已变 ${drift.stale_count} · 规划中 ${drift.planned_count} · 待办 ${open}`,
      ...issues.map((n) => `${n.key} · ${n.title}：${n.reason}`),
    ].join('\n');
    return { code: issues.length ? 1 : 0, data: drift, text };
  }
  const daemon = {
    status: running ? 'running' : 'stopped',
    port: running?.port ?? null,
    version: running?.version ?? null,
    mcp_sessions: running?.mcp_sessions ?? 0,
  };
  const clients = await clientStatus(options, steps);
  if (clients.some((c) => Object.values(c).includes('conflict')))
    steps.push('运行 glasspipe setup --dry-run 检查冲突，手动确认后再安装。');
  if (clients.some((c) => Object.values(c).includes('missing')))
    steps.push('运行 glasspipe setup 补齐配置并重启客户端。');
  if (live && !daemon.mcp_sessions) steps.push('在 AI 客户端连接 Glasspipe MCP，调用 check_drift 测试。');
  const project = {
    registered: !!local,
    project_id: local?.project_id ?? null,
    board_count: local?.board_count ?? 0,
    ok_count: drift?.ok_count ?? null,
    stale_count: drift?.stale_count ?? null,
    missing_count: drift?.missing_count ?? null,
    open_requests: open,
  };
  const text = [
    `服务 ${daemon.status} · 端口 ${daemon.port ?? '—'} · 版本 ${daemon.version ?? '—'} · MCP 会话 ${daemon.mcp_sessions}`,
    ...clients.map((c) => `${c.client} · MCP ${c.mcp} · Skill ${c.skill} · Hooks ${c.hooks}`),
    `项目 ${project.project_id ?? '未登记'} · 画板 ${project.board_count} · 正常 ${project.ok_count ?? '—'} · 源码缺失 ${project.missing_count ?? '—'} · 源码已变 ${project.stale_count ?? '—'} · 待办 ${open}`,
    ...steps.map((s) => `→ ${s}`),
  ].join('\n');
  return { code: 0, data: { daemon, clients, project, next_steps: steps }, text };
}
