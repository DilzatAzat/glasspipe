import type { PipelineBoard } from './types.js';

export function defaultBoardTitle(boardId: string): string {
  return boardId === 'live' ? 'Live Pipeline' : boardId;
}

/** Starter "live" board written on first boot so the UI has something to show. */
export function createSeedBoard(now: string): PipelineBoard {
  return {
    board_id: 'live',
    title: defaultBoardTitle('live'),
    updated_at: now,
    nodes: [
      {
        id: 'contract',
        title: 'Define interface contract',
        assignee: 'leader',
        status: 'done',
        position: { x: 0, y: 150 },
        spec: {
          responsibility: 'Agree on ports, data model, MCP tools and WS messages',
          inputs: ['Product brief'],
          outputs: ['docs/CONTRACT.md'],
        },
        detail: {
          summary: 'Contract published and shared with both workers.',
          files_changed: ['docs/CONTRACT.md'],
          blocker: null,
        },
        updated_at: now,
      },
      {
        id: 'server',
        title: 'Build MCP + WebSocket server',
        assignee: 'backend-agent',
        status: 'in_progress',
        position: { x: 300, y: 0 },
        spec: {
          responsibility: 'Expose 5 MCP tools, persist boards, broadcast updates',
          inputs: ['docs/CONTRACT.md'],
          outputs: ['server/'],
        },
        detail: {
          summary: 'Tools registered; wiring WebSocket broadcast.',
          files_changed: ['server/src/index.ts', 'server/src/tools.ts'],
          blocker: null,
        },
        updated_at: now,
      },
      {
        id: 'web',
        title: 'Build realtime canvas',
        assignee: 'frontend-agent',
        status: 'blocked',
        position: { x: 300, y: 300 },
        spec: {
          responsibility: 'Render boards with live updates and a detail drawer',
          inputs: ['docs/CONTRACT.md', 'ws://localhost:3100/ws'],
          outputs: ['web/'],
        },
        detail: {
          summary: 'Canvas skeleton ready.',
          files_changed: ['web/src/App.tsx'],
          blocker: 'Waiting for the server to emit board_updated events',
        },
        updated_at: now,
      },
      {
        id: 'e2e',
        title: 'End-to-end verification',
        assignee: null,
        status: 'todo',
        position: { x: 600, y: 150 },
        spec: {
          responsibility: 'Drive all MCP tools and confirm the canvas updates live',
          inputs: ['server/', 'web/'],
          outputs: ['Acceptance report'],
        },
        detail: {},
        updated_at: now,
      },
    ],
    edges: [
      { id: 'contract->server', source: 'contract', target: 'server', label: 'contract' },
      { id: 'contract->web', source: 'contract', target: 'web', label: 'contract' },
      { id: 'server->e2e', source: 'server', target: 'e2e' },
      { id: 'web->e2e', source: 'web', target: 'e2e' },
    ],
  };
}
