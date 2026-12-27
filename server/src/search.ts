import { effectiveAnchors } from './anchors.js';
import type { CodeAnchor, ColdStartDiscovery, NodeFreshness, PipelineBoard, SearchHit } from './types.js';

/**
 * Global search over the active project (docs/CONTRACT.md §4.2): mapped board nodes plus the
 * cold-start entries and literals. Case-insensitive substring match, ranked by field.
 */

export const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 200;
const SNIPPET_CHARS = 160;

const FIELD_SCORE: Record<string, number> = {
  error_case: 100,
  title: 80,
  anchor: 60,
  trigger: 50,
  outcome: 40,
  trace: 35,
  cold_start: 30,
};

function clip(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > SNIPPET_CHARS ? `${t.slice(0, SNIPPET_CHARS - 1)}…` : t;
}

/**
 * `prefix · text`, with text cut to a window around the first match of `q` so the matched
 * words are always visible, however long the text is.
 */
function clipAround(prefix: string, text: string, q: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const room = SNIPPET_CHARS - prefix.length - 3;
  if (t.length <= room) return `${prefix} · ${t}`;
  const at = Math.max(0, t.toLowerCase().indexOf(q));
  // Some text before the match, then as much after it as fits (room - 2 leaves space for "…").
  const start = Math.max(0, Math.min(at - Math.floor(room / 4), t.length - (room - 2)));
  const end = Math.min(t.length, start + room - 2);
  return `${prefix} · ${start > 0 ? '…' : ''}${t.slice(start, end)}${end < t.length ? '…' : ''}`;
}

/** Board titles from the root down to `boardId`, following parent_board_id (cycle-safe). */
function breadcrumb(boards: Readonly<Record<string, PipelineBoard>>, boardId: string): string[] {
  const parentOf = new Map<string, string>();
  for (const b of Object.values(boards)) {
    if (b.parent_board_id && boards[b.parent_board_id]) parentOf.set(b.board_id, b.parent_board_id);
    for (const n of b.nodes ?? []) {
      if (n.child_board_id && boards[n.child_board_id] && !parentOf.has(n.child_board_id)) {
        parentOf.set(n.child_board_id, b.board_id);
      }
    }
  }
  const trail: string[] = [];
  const seen = new Set<string>();
  for (let id: string | undefined = boardId; id && boards[id] && !seen.has(id); id = parentOf.get(id)) {
    seen.add(id);
    trail.unshift(boards[id].title);
  }
  return trail;
}

export function search(
  query: string,
  boards: Readonly<Record<string, PipelineBoard>>,
  coldStart: ColdStartDiscovery | null,
  limit = DEFAULT_LIMIT,
  freshness: Readonly<Record<string, NodeFreshness>> = {},
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const has = (s: string | null | undefined) => !!s && s.toLowerCase().includes(q);
  const scored: Array<{ hit: SearchHit; score: number }> = [];
  const crumbs = new Map<string, string[]>();
  const crumbFor = (id: string) => {
    if (!crumbs.has(id)) crumbs.set(id, breadcrumb(boards, id));
    return crumbs.get(id)!;
  };

  for (const board of Object.values(boards)) {
    for (const node of board.nodes ?? []) {
      const anchors = effectiveAnchors(node);
      const base: Pick<SearchHit, 'board_id' | 'board_title' | 'breadcrumb' | 'node_id' | 'node_title' | 'node_kind'> = {
        board_id: board.board_id,
        board_title: board.title,
        breadcrumb: [...crumbFor(board.board_id), node.title],
        node_id: node.id,
        node_title: node.title,
        node_kind: node.kind ?? 'module',
      };
      const firstAnchor = anchors[0];
      // Focus line of the same anchor from the cached freshness, when it resolved.
      const resolved = freshness[`${board.board_id}:${node.id}`]?.resolved_anchors ?? [];
      const lineOf = (a: CodeAnchor, text = a.text): { line?: number } => {
        const r = resolved.find(
          (x) => x.path === a.path && (x.symbol ?? '') === (a.symbol ?? '') && (x.text ?? '') === (a.text ?? '') && (x.anchor_id ?? '') === (a.id ?? ''),
        );
        // The anchor's focus line only locates the anchor's own text; an error message that
        // differs from it is left for the client to search.
        return r?.focus_line && text === a.text ? { line: r.focus_line } : {};
      };

      for (const ec of node.error_cases ?? []) {
        const field = has(ec.message) ? ec.message : has(ec.code) ? ec.code! : has(ec.condition) ? ec.condition : null;
        if (!field) continue;
        const anchor = (ec.anchor_id && anchors.find((a) => a.id === ec.anchor_id)) || firstAnchor;
        scored.push({
          score: FIELD_SCORE.error_case + (has(ec.message) ? 5 : 0),
          hit: {
            kind: 'error_case',
            ...base,
            matched_field: 'error_case',
            snippet: clip([ec.code, ec.message].filter(Boolean).join(' · ')),
            ...(anchor ? { anchor: { path: anchor.path, text: ec.message, ...(anchor.symbol ? { symbol: anchor.symbol } : {}), ...lineOf(anchor, ec.message) } } : {}),
          },
        });
      }

      const fields: Array<[string, string | null | undefined]> = [
        ['title', node.title],
        ['trigger', node.trigger],
        ['outcome', node.outcome],
      ];
      let matched: [string, string] | null = null;
      for (const [name, value] of fields) {
        if (has(value)) {
          matched = [name, value!];
          break;
        }
      }
      const anchorHit = anchors.find((a) => has(a.path) || has(a.symbol) || has(a.text));
      if (!matched && anchorHit) {
        matched = ['anchor', [anchorHit.path, anchorHit.symbol, anchorHit.text].filter(Boolean).join(' · ')];
      }
      // White-box steps (docs/CONTRACT.md §5.2): "签名校验" finds the node whose trace mentions it.
      const traceHit = !matched ? node.trace?.find((t) => has(t.title) || has(t.detail)) : undefined;
      const traceAnchor = traceHit?.anchor_id ? anchors.find((a) => a.id === traceHit.anchor_id) : undefined;
      let traceSnippet: string | null = null;
      if (traceHit) {
        matched = ['trace', traceHit.title];
        traceSnippet = clipAround(traceHit.stage, has(traceHit.title) ? traceHit.title : traceHit.detail!, q);
      }
      if (matched) {
        // A trace step with no code of its own points at the node only, never at an unrelated file.
        const a = traceHit ? traceAnchor : (anchorHit ?? firstAnchor);
        scored.push({
          score: FIELD_SCORE[matched[0]] + (node.title.toLowerCase() === q ? 10 : 0),
          hit: {
            kind: 'node',
            ...base,
            matched_field: matched[0],
            snippet: traceSnippet ?? clip(matched[1]),
            ...(a ? { anchor: { path: a.path, ...(a.symbol ? { symbol: a.symbol } : {}), ...(a.text ? { text: a.text } : {}), ...lineOf(a) } } : {}),
          },
        });
      }
    }
  }

  if (coldStart) {
    for (const l of coldStart.error_literals) {
      if (!has(l.message) && !has(l.code)) continue;
      const first = l.occurrences[0];
      scored.push({
        score: FIELD_SCORE.cold_start + 5,
        hit: {
          kind: 'discovered_literal',
          matched_field: 'cold_start',
          snippet: clip([l.code, l.message].filter(Boolean).join(' · ') + (l.occurrences.length > 1 ? `（${l.occurrences.length} 处）` : '')),
          ...(first ? { anchor: { path: first.path, line: first.line, text: l.message } } : {}),
        },
      });
    }
    for (const e of coldStart.entries) {
      if (!has(e.label) && !has(e.anchor.path) && !has(e.anchor.symbol) && !has(e.anchor.text)) continue;
      scored.push({
        score: FIELD_SCORE.cold_start,
        hit: {
          kind: 'discovered_entry',
          matched_field: 'cold_start',
          snippet: clip(e.label),
          anchor: { ...e.anchor },
        },
      });
    }
  }

  const max = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit) || DEFAULT_LIMIT));
  return scored
    .sort((a, b) => b.score - a.score || (a.hit.snippet.length - b.hit.snippet.length))
    .slice(0, max)
    .map((s) => s.hit);
}
