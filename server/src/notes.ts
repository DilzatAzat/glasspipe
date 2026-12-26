import { randomUUID } from 'node:crypto';
import { StoreError, type MutationResult } from './store.js';
import type { ProjectContext, ProjectManager } from './projects.js';
import type { HumanNote, PipelineBoard, PipelineNode } from './types.js';

/**
 * Human optimization notes on nodes (docs/CONTRACT.md §1). Every change goes through the
 * store mutex and atomic write, then is broadcast as board_updated like an MCP write.
 */

export const NOTE_MAX_CHARS = 2000;

export type NoteEvent = 'add_note' | 'update_note' | 'delete_note' | 'verify_node';

/** StoreError with the HTTP status the REST layer should return. */
export class NoteError extends StoreError {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

function findNode(boards: Record<string, PipelineBoard>, boardId: string, nodeId: string): PipelineNode {
  const board = boards[boardId];
  if (!board) throw new NoteError(404, `Board "${boardId}" not found`);
  const node = board.nodes.find((n) => n.id === nodeId);
  if (!node) throw new NoteError(404, `Node "${nodeId}" not found on board "${boardId}"`);
  return node;
}

function findNote(node: PipelineNode, noteId: string): HumanNote {
  const note = node.human_notes?.find((n) => n.id === noteId);
  if (!note) throw new NoteError(404, `Note "${noteId}" not found on node "${node.id}"`);
  return note;
}

/** Trimmed, non-empty text of at most NOTE_MAX_CHARS characters. */
export function validateNoteText(value: unknown): string {
  if (typeof value !== 'string') throw new NoteError(400, '"text" must be a string');
  const text = value.trim();
  if (!text) throw new NoteError(400, '"text" must not be empty');
  if ([...text].length > NOTE_MAX_CHARS) throw new NoteError(400, `"text" exceeds ${NOTE_MAX_CHARS} characters`);
  return text;
}

export interface NotePatch {
  text?: string;
  resolved?: boolean;
}

export function validateNotePatch(body: unknown): NotePatch {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new NoteError(400, 'Body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  const patch: NotePatch = {};
  if (b.text !== undefined) patch.text = validateNoteText(b.text);
  if (b.resolved !== undefined) {
    if (typeof b.resolved !== 'boolean') throw new NoteError(400, '"resolved" must be a boolean');
    patch.resolved = b.resolved;
  }
  if (patch.text === undefined && patch.resolved === undefined) {
    throw new NoteError(400, 'Nothing to update: pass "text" and/or "resolved"');
  }
  return patch;
}

export class NotesService {
  constructor(private readonly manager: ProjectManager) {}

  /**
   * Stamps verified_at_commit = HEAD on a node (docs/CONTRACT.md §3.1) and returns the
   * node with its recomputed freshness.
   */
  async verify(ctx: ProjectContext, boardId: string, nodeId: string, head: string | null): Promise<MutationResult<PipelineNode>> {
    return this.write(ctx, 'verify_node', boardId, (boards, now) => {
      const node = findNode(boards, boardId, nodeId);
      node.verified_at_commit = head;
      node.updated_at = now;
      return node;
    });
  }

  async add(ctx: ProjectContext, boardId: string, nodeId: string, text: string): Promise<MutationResult<HumanNote>> {
    return this.write(ctx, 'add_note', boardId, (boards, now) => {
      const node = findNode(boards, boardId, nodeId);
      const note: HumanNote = { id: `note_${randomUUID()}`, text, created_at: now, resolved: false };
      node.human_notes = [...(node.human_notes ?? []), note];
      node.updated_at = now;
      return note;
    });
  }

  async update(ctx: ProjectContext, boardId: string, nodeId: string, noteId: string, patch: NotePatch): Promise<MutationResult<HumanNote>> {
    return this.write(ctx, 'update_note', boardId, (boards, now) => {
      const node = findNode(boards, boardId, nodeId);
      const note = findNote(node, noteId);
      if (patch.text !== undefined) note.text = patch.text;
      if (patch.resolved !== undefined) note.resolved = patch.resolved;
      node.updated_at = now;
      return note;
    });
  }

  async remove(ctx: ProjectContext, boardId: string, nodeId: string, noteId: string): Promise<MutationResult<HumanNote>> {
    return this.write(ctx, 'delete_note', boardId, (boards, now) => {
      const node = findNode(boards, boardId, nodeId);
      const note = findNote(node, noteId);
      node.human_notes = node.human_notes!.filter((n) => n.id !== noteId);
      node.updated_at = now;
      return note;
    });
  }

  /**
   * `ctx` is the project pinned when the request arrived; it is never re-read from the
   * manager, so a project switch during the request cannot redirect the write.
   */
  private async write<T>(
    ctx: ProjectContext,
    event: NoteEvent,
    boardId: string,
    mutator: (boards: Record<string, PipelineBoard>, now: string) => T,
  ): Promise<MutationResult<T>> {
    const writable = this.manager.writableContext(ctx);
    const result = await writable.store.mutate(boardId, mutator);
    await this.manager.commit(event, writable, result);
    return result;
  }
}
