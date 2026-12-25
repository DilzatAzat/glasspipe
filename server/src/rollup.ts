import type { BoardViewMode, NodeStatus, PipelineBoard } from './types.js';

export interface ActiveAgent {
  assignee: string;
  board_id: string;
  node_id: string;
  title: string;
  status: NodeStatus;
  current_task: string | null;
}

export interface ChildBoardSummary {
  board_id: string;
  title: string;
  view_mode: BoardViewMode;
  /** Nodes on the child board itself. */
  node_count: number;
  /** Agents holding an unfinished node anywhere in the child board's subtree. */
  active_agents: ActiveAgent[];
  /** Nodes across the whole subtree (child board plus every board below it). */
  total_node_count: number;
  /** Boards below the child board that the subtree links to. */
  descendant_board_count: number;
  /** Blocked nodes across the whole subtree. */
  blocked_count: number;
}

/**
 * Summarizes the board linked from a node, walking child_board_id links recursively.
 *
 * Each board is visited at most once, and the board holding the starting node is marked
 * visited up front, so cycles (A -> B -> A) and diamonds (two nodes linking the same board)
 * never loop or double count. Links to boards that do not exist are skipped.
 *
 * An agent counts as active when it is assigned to a node whose status is not "done".
 */
export function summarizeChildBoard(
  boards: Record<string, PipelineBoard>,
  fromBoardId: string,
  childBoardId: string,
): ChildBoardSummary | null {
  const child = boards[childBoardId];
  if (!child) return null;

  const visited = new Set<string>([fromBoardId]);
  const stack = [childBoardId];
  const activeAgents: ActiveAgent[] = [];
  let totalNodes = 0;
  let blocked = 0;
  let boardsSeen = 0;

  while (stack.length > 0) {
    const id = stack.pop()!;
    const board = boards[id];
    if (!board || visited.has(id)) continue;
    visited.add(id);
    boardsSeen += 1;
    for (const node of board.nodes) {
      totalNodes += 1;
      if (node.status === 'blocked') blocked += 1;
      if (node.assignee && node.status !== 'done') {
        activeAgents.push({
          assignee: node.assignee,
          board_id: board.board_id,
          node_id: node.id,
          title: node.title,
          status: node.status,
          current_task: node.current_task ?? null,
        });
      }
      if (node.child_board_id && !visited.has(node.child_board_id)) stack.push(node.child_board_id);
    }
  }

  return {
    board_id: child.board_id,
    title: child.title,
    view_mode: child.view_mode ?? 'architecture',
    node_count: child.nodes.length,
    active_agents: activeAgents,
    total_node_count: totalNodes,
    descendant_board_count: boardsSeen - 1,
    blocked_count: blocked,
  };
}
