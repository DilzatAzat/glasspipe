import type { CodeAnchor, PipelineBoard, PipelineNode } from './types.js';

/**
 * CodeAnchor normalization (docs/CONTRACT.md §2.2).
 *
 * `anchors` is authoritative. Older data only has `module_path` ("a + b (note)#L12"), so
 * when anchors are missing it is split into clean `{ path }` entries. `module_path` is kept
 * as the display form, rebuilt from the anchors on every save.
 */

/** Repo-relative, slash-normalized path, or null when the entry is unusable. */
export function cleanAnchorPath(raw: string): string | null {
  let p = raw.trim().replace(/\\/g, '/');
  p = p.replace(/\s*[（(][^()（）]*[)）]\s*$/, ''); // trailing "(note)" / "（备注）"
  p = p.replace(/#L?\d+(-L?\d+)?$/i, '').replace(/#.*$/, ''); // "#L12", "#L12-L20", "#symbol"
  p = p.replace(/:\d+(:\d+)?$/, ''); // "file.ts:12", "file.ts:12:3"
  p = p.replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '').trim();
  if (!p || p === '.' || p === '*' || p === '**') return null;
  return p;
}

/** Splits a legacy module_path on "+" or "," into anchors. */
export function anchorsFromModulePath(modulePath: string | null | undefined): CodeAnchor[] {
  if (!modulePath) return [];
  const seen = new Set<string>();
  const out: CodeAnchor[] = [];
  for (const part of modulePath.split(/[+,]/)) {
    const p = cleanAnchorPath(part);
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push({ path: p });
    }
  }
  return out;
}

/** Cleans explicit anchors: normalized paths, empty optional fields dropped, duplicates merged. */
export function cleanAnchors(anchors: CodeAnchor[]): CodeAnchor[] {
  const seen = new Set<string>();
  const out: CodeAnchor[] = [];
  for (const a of anchors) {
    const p = cleanAnchorPath(a.path);
    if (!p) continue;
    const anchor: CodeAnchor = { path: p };
    if (a.id?.trim()) anchor.id = a.id.trim();
    if (a.symbol?.trim()) anchor.symbol = a.symbol.trim();
    if (a.text) anchor.text = a.text;
    if (a.note?.trim()) anchor.note = a.note.trim();
    const key = `${anchor.id ?? ''}\0${p}\0${anchor.symbol ?? ''}\0${anchor.text ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(anchor);
  }
  return out;
}

/** The anchors used for matching and resolution: explicit ones, else derived from module_path. */
export function effectiveAnchors(node: Pick<PipelineNode, 'anchors' | 'module_path'>): CodeAnchor[] {
  return node.anchors && node.anchors.length > 0 ? cleanAnchors(node.anchors) : anchorsFromModulePath(node.module_path);
}

/** Display string for module_path. */
export function modulePathFromAnchors(anchors: CodeAnchor[]): string | null {
  const paths = [...new Set(anchors.map((a) => a.path))];
  return paths.length > 0 ? paths.join(' + ') : null;
}

/**
 * Normalizes a node in place: anchors filled from module_path when missing, module_path
 * rebuilt from anchors, and status defaulted to "done" (retired from the UI).
 */
export function normalizeNode(node: PipelineNode): PipelineNode {
  const anchors = effectiveAnchors(node);
  if (anchors.length > 0) {
    node.anchors = anchors;
    node.module_path = modulePathFromAnchors(anchors);
  } else if (node.anchors) {
    node.anchors = [];
  }
  if (!node.status) node.status = 'done';
  return node;
}

export function normalizeBoards(boards: Record<string, PipelineBoard>): Record<string, PipelineBoard> {
  for (const board of Object.values(boards)) {
    for (const node of board.nodes ?? []) normalizeNode(node);
  }
  return boards;
}
