import { ApiError, type Client } from './client.js';
import { backspace } from './width.js';
import type { Key, Mouse } from './input.js';
import type { CanvasScene, HitRect, HitTarget, NavDir, RenderedViewport } from './canvasTypes.js';
import { buildArchScene, buildJourneyScene, buildWorkScene, focusScroll, neighborOf } from './layout.js';
import {
  dimension,
  initialView,
  mapRows,
  marks,
  nodeKey,
  planned,
  root,
  views,
  workRows,
  type Board,
  type Diff,
  type Hit,
  type Mark,
  type Preview,
  type Row,
  type Snapshot,
  type Source,
  type Step,
  type View,
} from './model.js';

type Rect = Omit<HitRect, 'target'>;
const contains = (rect: Rect, x: number, y: number) =>
  x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
const directions = new Map<string, NavDir>([
  ['up', 'up'],
  ['down', 'down'],
  ['left', 'left'],
  ['right', 'right'],
  ['k', 'up'],
  ['j', 'down'],
  ['h', 'left'],
  ['l', 'right'],
]);

type Location = { board: string; selected?: string };
type Target = { board: Board; node: Step };
const targetKey = ({ board, node }: Target) => JSON.stringify([board.board_id, node.id]);
type Panel =
  | { kind: 'help' | 'detail' }
  | { kind: 'compose'; target: Target; text: string; scope: number }
  | { kind: 'search'; text: string; hits?: Hit[]; index: number; loading?: boolean }
  | {
      kind: 'file';
      sources: Source[];
      index: number;
      data?: Preview;
      focusWidth?: number;
      standalone?: boolean;
    }
  | {
      kind: 'diff';
      sources: Source[];
      index: number;
      base?: string;
      review?: Mark;
      data?: Diff;
      standalone?: boolean;
    };
const readOnly = '示例项目只读，无法修改。';
const cycle = (index: number, delta: number, size: number) => (index + delta + size) % size;
const message = (e: unknown) => (e instanceof Error ? e.message : '请求失败');

export class State {
  view: View;
  stack: Location[] = [];
  private collapsed = new Map<string, Set<string>>();
  get collapsedIds() {
    const id = this.board?.board_id ?? '';
    if (!this.collapsed.has(id)) this.collapsed.set(id, new Set());
    return this.collapsed.get(id)!;
  }
  tabs: (Rect & { view: View })[] = [];
  backButton?: Rect;
  modal?: { box: Rect; close: Rect };
  private lastClick?: { key: string; time: number };
  private width = 80;
  private height = 21;
  private scene?: CanvasScene;
  private viewport?: RenderedViewport;
  private manualPan = false;
  scrollX = 0;
  scrollY = 0;
  protected workFocus?: string;
  private workTarget?: HitTarget;
  private drafts = new Map<string, { text: string; scope: number; error?: string }>();
  modalTooSmall = false;
  selectedPhaseIndex = 0;
  spansExpanded = false;
  rows: Row[] = [];
  index = 0;
  panel?: Panel;
  scroll = 0;
  maxScroll = 0;
  notice = '';
  connected = false;
  writing = false;
  private reviewId?: string;
  private activeRun?: string;
  constructor(
    public data: Snapshot,
    private api: Client,
    view?: View,
  ) {
    this.view = view ?? initialView(data);
    this.rebuild();
  }
  get board() {
    const loc = this.stack.at(-1);
    return loc ? this.data.boards[loc.board] : root(this.data, this.view);
  }
  get row(): Row | undefined {
    return this.rows[this.index];
  }
  get previewRun() {
    const target = this.workTarget;
    if (target?.kind === 'run' && target.id !== this.activeRun)
      return this.data.runs.find((run) => run.id === target.id);
  }
  get reviews() {
    const row = this.row;
    return row?.board && row.node
      ? marks(this.data, row.board, row.node).filter((m) => m.state === 'review')
      : [];
  }
  get review() {
    const reviews = this.reviews;
    return reviews.find((r) => r.id === this.reviewId) ?? reviews[0];
  }
  // Scope 0 covers the whole step; Tab cycles through individual messages and back.
  get scopeLabel() {
    const p = this.panel;
    if (p?.kind !== 'compose') return '';
    const { board, node } = p.target;
    const cases = node.error_cases ?? [];
    const single = cases[p.scope - 1];
    if (single) return `只改这条 ${single.code || ''} 提示`;
    if (cases.length > 1) return `全部 ${cases.length} 条提示`;
    return planned(this.data, board, node) ? '实现该规划模块' : '整个步骤';
  }
  get editing() {
    return (
      !this.modalTooSmall &&
      (this.panel?.kind === 'compose' || (this.panel?.kind === 'search' && !this.panel.hits))
    );
  }
  private show(panel?: Panel) {
    if (this.panel?.kind === 'compose') {
      const { target, text, scope } = this.panel;
      const key = targetKey(target);
      if (text)
        this.drafts.set(key, { text, scope, error: JSON.stringify(target.node.error_cases?.[scope - 1]) });
      else this.drafts.delete(key);
    }
    this.modal = undefined;
    this.lastClick = undefined;
    this.panel = panel;
    this.scroll = this.maxScroll = 0;
    this.notice = '';
  }
  private resetCamera() {
    this.scrollX = this.scrollY = 0;
    this.manualPan = false;
    this.scene = this.viewport = this.lastClick = undefined;
    this.reviewId = undefined;
  }
  private rebuild(key?: string) {
    this.scene = this.viewport = this.workTarget = undefined;
    const b = this.board;
    this.rows =
      this.view === 'work' ? workRows(this.data, this.activeRun) : b ? mapRows(this.data, b, new Set()) : [];
    this.index = Math.max(
      0,
      this.rows.findIndex((row) => row.key === key),
    );
    // Moving onto another run pill previews it. Only Enter/click activates it;
    // a live update between those actions must not switch the pipeline.
    const active = this.rows.find((row) => row.run && row.key === this.activeRun) ?? this.rows[0];
    if (this.activeRun !== active?.run?.id) {
      this.activeRun = active?.run?.id;
      this.workFocus = this.workTarget = undefined;
      this.spansExpanded = false;
      this.selectedPhaseIndex = 0;
    }
    this.selectedPhaseIndex = Math.min(
      this.selectedPhaseIndex,
      Math.max(0, (active?.run?.phases?.length ?? 0) - 1),
    );
  }
  update(data: Snapshot) {
    if (data.project_id !== this.data.project_id) return;
    const key = this.row?.key;
    const restart = data.instance_id !== this.data.instance_id || data.stream_id !== this.data.stream_id;
    this.data = data;
    if (this.stack.some((loc) => !data.boards[loc.board])) this.stack = [];
    this.rebuild(key);
    if (restart || this.row?.key !== key) {
      this.show();
      this.resetCamera();
      this.notice = restart ? '已重新连接，数据已刷新' : '列表已更新';
    }
  }
  private switchTo(view: View) {
    this.resetCamera();
    this.view = view;
    this.stack = [];
    this.reviewId = this.activeRun = undefined;
    this.show();
    this.rebuild();
  }
  private jump(boardId: string, nodeId: string) {
    const board = this.data.boards[boardId];
    const node = board?.nodes.find((n) => n.id === nodeId);
    if (!node) {
      this.notice = '地图中暂未找到这个步骤';
      return;
    }
    this.switchTo(dimension(board));

    const parents = new Map<string, Target>();
    for (const b of Object.values(this.data.boards)) {
      for (const n of b.nodes) {
        if (n.child_board_id) parents.set(n.child_board_id, { board: b, node: n });
      }
    }
    let next: Target | undefined = { board, node };
    const visited = new Set<string>();
    while (next && !visited.has(next.board.board_id)) {
      const id: string = next.board.board_id;
      visited.add(id);
      this.collapsed.delete(id);
      this.stack.unshift({ board: id, selected: nodeKey(next.board, next.node) });
      next = parents.get(id);
    }
    this.rebuild(this.stack.at(-1)?.selected);
  }
  private back() {
    if (this.panel) this.show();
    else if (this.stack.length > 1) {
      this.stack.pop();
      this.resetCamera();
      this.rebuild(this.stack.at(-1)?.selected);
    }
  }

  protected buildScene(viewportWidth: number, viewportHeight: number): CanvasScene | undefined {
    const size = { snapshot: this.data, viewportWidth, viewportHeight };
    if (this.view === 'work') {
      const runs = this.rows.flatMap((row) => (row.run && row.key === row.run.id ? [row.run] : []));
      if (!runs.length) return;
      return buildWorkScene({
        ...size,
        runs,
        selectedRunId: this.activeRun,
        selectedPhaseIndex: this.selectedPhaseIndex,
        focusedId: this.workFocus,
        spansExpanded: this.spansExpanded,
      });
    }
    const board = this.board;
    if (!board?.nodes.length) return;
    const input = { ...size, board, selectedId: this.row?.node?.id };
    return this.view === 'arch' && board.view_mode !== 'tree'
      ? buildArchScene(input)
      : buildJourneyScene({ ...input, collapsedIds: this.collapsedIds });
  }

  // Hit rectangles are viewport-relative. Work card IDs are opaque: resolve their
  // semantic action by intersecting the visible card with the renderer's hits.
  private cardRect(card: Rect): Rect {
    return { x: card.x - this.scrollX, y: card.y - this.scrollY, width: card.width, height: card.height };
  }
  private overlaps(a: Rect, b: Rect) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }
  canvas(width: number, height: number, color: boolean) {
    if (this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      this.scene = undefined;
      this.manualPan = false;
    }
    const scene = (this.scene ??= this.buildScene(width, height));
    if (!scene) {
      this.viewport = this.workTarget = this.workFocus = undefined;
      return;
    }
    if (!this.manualPan) {
      const camera = focusScroll(scene, width, height, this.scrollX, this.scrollY);
      this.scrollX = camera.scrollX;
      this.scrollY = camera.scrollY;
    }
    const frame = scene.render({ width, height, scrollX: this.scrollX, scrollY: this.scrollY, color });
    this.viewport = frame;
    this.scrollX = frame.scrollX;
    this.scrollY = frame.scrollY;
    if (scene.view === 'work') {
      this.workFocus = scene.focusedId;
      const card = scene.cards.find((c) => c.id === scene.focusedId);
      const box = card && this.cardRect(card);
      const hit = box && frame.hits.find((h) => this.overlaps(box, h));
      this.selectWork(hit?.target.kind === 'node' ? undefined : hit?.target);
    }
    return frame;
  }
  private pan(dx: number, dy: number) {
    if (!this.scene) this.canvas(this.width, this.height, false);
    if (!this.scene) return;
    this.manualPan = true;
    this.workTarget = this.viewport = undefined;
    this.scrollX = Math.max(0, Math.min(this.scrollX + dx, this.scene.worldWidth - this.width));
    this.scrollY = Math.max(0, Math.min(this.scrollY + dy, this.scene.worldHeight - this.height));
  }
  private selectNode(id: string) {
    const index = this.rows.findIndex((row) => row.node?.id === id);
    if (index < 0) return;
    this.index = index;
    this.reviewId = undefined;
    this.scene = undefined;
    this.manualPan = false;
  }
  private move(dir: NavDir) {
    this.manualPan = false;
    // Several keys may arrive before the next scheduled paint.
    if (!this.scene) this.canvas(this.width, this.height, false);
    const scene = this.scene;
    if (!scene) {
      if (dir === 'left') this.back();
      return;
    }
    const selected = scene.focusedId ?? (this.view === 'work' ? this.workFocus : this.row?.node?.id);
    const next = neighborOf(scene, selected, dir);
    if (!next) {
      if (dir === 'left' && this.stack.length > 1) {
        const card = scene.cards.find((c) => c.id === selected);
        if (!card || !scene.cards.some((c) => c.col < card.col)) this.back();
      }
      return;
    }
    if (this.view !== 'work') this.selectNode(next);
    else {
      this.workFocus = next;
      this.workTarget = undefined;
      this.scene = undefined;
      this.canvas(this.width, this.height, false);
    }
  }
  private selectWork(target?: HitTarget) {
    this.workTarget = target;
    if (target?.kind === 'phase' && target.index !== this.selectedPhaseIndex) {
      this.selectedPhaseIndex = target.index;
      this.scene = undefined;
    }
    // A run pill is a preview, not a switch. The pipeline and details stay on the active run.
    const index =
      target?.kind === 'module'
        ? this.rows.findIndex(
            (row) =>
              row.run?.id === this.activeRun &&
              row.board?.board_id === target.board_id &&
              row.node?.id === target.node_id,
          )
        : -1;
    if (target?.kind === 'module' && index < 0) this.workTarget = undefined;
    const next = index >= 0 ? index : this.rows.findIndex((row) => row.key === this.activeRun);
    if (next !== this.index) this.reviewId = undefined;
    if (next >= 0) this.index = next;
  }
  private toggleSpans() {
    this.spansExpanded = !this.spansExpanded;
    this.scene = undefined;
  }
  private activateWork(target?: HitTarget) {
    if (target?.kind === 'module') return this.jump(target.board_id, target.node_id);
    if (target?.kind === 'expand_spans') return this.toggleSpans();
    if (target?.kind === 'run') {
      if (this.activeRun !== target.id) {
        this.resetCamera();
        this.activeRun = target.id;
        this.selectedPhaseIndex = 0;
        this.spansExpanded = false;
        this.workFocus = this.workTarget = undefined;
        this.rebuild(target.id);
      }
      return;
    }
    this.show({ kind: 'detail' });
  }
  private enter() {
    if (this.view === 'work') {
      if (!this.scene || !this.viewport) this.canvas(this.width, this.height, false);
      if (this.row && this.workTarget) this.activateWork(this.workTarget);
      return;
    }
    const { board, node, key } = this.row ?? {};
    if (!board || !node) return;
    const child = node.child_board_id;
    if (child && this.data.boards[child]) {
      if (this.stack.some((loc) => loc.board === child) || child === board.board_id) return;
      if (!this.stack.length) this.stack.push({ board: board.board_id });
      this.stack.at(-1)!.selected = key;
      this.stack.push({ board: child });
      this.resetCamera();
      this.rebuild();
    } else this.show({ kind: 'detail' });
  }
  private mouse({ action, col, row }: Mouse) {
    if (col < 0 || col >= this.width || row < 0 || row >= this.height + 3) return;
    if (action !== 'click') {
      const horizontal = action === 'wheelLeft' || action === 'wheelRight';
      const delta = action === 'wheelUp' || action === 'wheelLeft' ? -3 : 3;
      const p = this.panel;
      if (p && horizontal) return;
      if (p?.kind === 'search' && p.hits) p.index = Math.max(0, Math.min(p.index + delta, p.hits.length - 1));
      else if (p) this.scroll = Math.max(0, Math.min(this.scroll + delta, this.maxScroll));
      else {
        if (!this.viewport) this.canvas(this.width, this.height, false);
        const can = this.viewport?.canScroll;
        if (horizontal || (can && !can.up && !can.down && (can.left || can.right))) this.pan(delta, 0);
        else this.pan(0, delta);
      }
      return;
    }
    if (this.panel) {
      if (this.modal && (!contains(this.modal.box, col, row) || contains(this.modal.close, col, row)))
        this.show();
      return;
    }
    this.notice = '';
    const tab = this.tabs.find((t) => contains(t, col, row));
    if (tab) return this.switchTo(tab.view);
    if (this.backButton && contains(this.backButton, col, row)) return this.back();
    if (row < 2 || row >= this.height + 2) return;
    if (!this.scene || !this.viewport) this.canvas(this.width, this.height, false);
    this.manualPan = false;
    const hit = this.viewport?.hits.find((h) => contains(h, col, row - 2));
    if (!hit) return;
    const target = hit.target;
    if (target.kind === 'node') {
      if (this.view === 'work' || !this.board) return;
      const key = JSON.stringify([this.board.board_id, target.id]);
      const time = performance.now();
      const again = this.lastClick?.key === key && time - this.lastClick.time <= 450;
      const selected = this.row?.node?.id === target.id;
      this.lastClick = { key, time };
      this.selectNode(target.id);
      if ((again || selected) && this.row?.node?.id === target.id) this.enter();
    } else if (this.view === 'work') {
      const card = this.scene?.cards.find((c) => contains(this.cardRect(c), col, row - 2));
      if (!card) return;
      this.workFocus = card.id;
      this.scene = undefined;
      this.selectWork(target);
      if (target.kind !== 'phase') this.activateWork(target);
    }
  }
  private async preview(
    kind: 'file' | 'diff',
    sources: Source[],
    index = 0,
    options: { review?: Mark; base?: string; standalone?: boolean } = {},
  ) {
    if (!sources.length) {
      this.notice = '此步骤还没有关联文件';
      return;
    }
    const p: Panel =
      kind === 'file'
        ? { kind, sources, index, standalone: options.standalone }
        : { kind, sources, index, ...options };
    this.show(p);
    try {
      if (p.kind === 'file') {
        const data = await this.api.file(sources[index]);
        if (p === this.panel) p.data = data;
      } else p.data = await this.api.diff(sources[index].path, p.base);
    } catch (e) {
      if (p === this.panel) this.notice = message(e);
    }
  }
  // A snapshot can arrive after the last paint but before the key. Never retarget a
  // pending action to a different row, or approve a different review in an open diff.
  private canWriteTarget(expected?: Target, review?: Mark) {
    const before = this.row;
    if (!this.scene || !this.viewport) this.canvas(this.width, this.height, false);
    const { board, node, run } = this.row ?? {};
    const target = this.workTarget;
    const focused =
      this.view === 'work'
        ? target?.kind === 'module' &&
          this.workFocus === this.scene?.focusedId &&
          run?.id === this.activeRun &&
          target.board_id === board?.board_id &&
          target.node_id === node?.id
        : this.scene?.focusedId === node?.id && this.board?.board_id === board?.board_id;
    if (
      board &&
      node &&
      before === this.row &&
      focused &&
      (!expected || targetKey(expected) === targetKey({ board, node })) &&
      (!review ||
        (review.board_id === board.board_id &&
          review.node_id === node.id &&
          this.reviews.some((m) => m.id === review.id)))
    )
      return true;
    this.show();
    this.viewport = this.workTarget = this.reviewId = undefined;
    this.notice = '目标已变化，请重新选择要操作的步骤';
    return false;
  }
  private async write(action: () => Promise<unknown>, success: string) {
    if (this.writing) return;
    if (this.data.is_demo) {
      this.notice = readOnly;
      return;
    }
    if (!this.connected) {
      this.notice = '连接恢复后再提交';
      return;
    }
    const panel = this.panel;
    this.writing = true;
    this.notice = '正在提交…';
    try {
      await action();
      if (panel === this.panel) this.show();
      if (panel?.kind === 'compose' && this.drafts.get(targetKey(panel.target))?.text === panel.text)
        this.drafts.delete(targetKey(panel.target));
      this.notice = success;
    } catch (e) {
      this.notice =
        e instanceof ApiError
          ? e.status === 409
            ? '待办已更新，请重新查看后再操作'
            : e.message
          : '未收到确认，请核对最新状态；未自动重试';
    } finally {
      this.writing = false;
    }
  }
  private async edit(key: Exclude<Key, Mouse>) {
    const p = this.panel;
    if (!p || (p.kind !== 'compose' && p.kind !== 'search') || this.writing) return;
    if (p.kind === 'search' && p.loading) return;
    this.notice = '';
    if (typeof key === 'object') {
      if (p.text.length + key.text.length > 4000) {
        this.notice = '内容超过 4000 字符，未追加本次输入';
        return;
      }
      p.text += key.text;
    } else if (key === 'backspace') p.text = backspace(p.text);
    else if (p.kind === 'compose' && key === 'tab')
      p.scope = cycle(p.scope, 1, (p.target.node.error_cases?.length ?? 0) + 1);
    else if (key === 'enter' && p.text.trim()) {
      if (p.kind === 'search') {
        p.loading = true;
        try {
          p.hits = (await this.api.search(p.text.trim())).hits;
        } catch (e) {
          if (this.panel === p) this.notice = message(e);
        } finally {
          p.loading = false;
        }
      } else {
        if (!this.canWriteTarget(p.target)) return;
        const { board, node } = p.target;
        const error = node.error_cases?.[p.scope - 1];
        const current = this.row?.node?.error_cases?.[p.scope - 1];
        if (
          error &&
          (error.message !== current?.message ||
            error.condition !== current.condition ||
            error.code !== current.code)
        ) {
          this.notice = '提示已变化，请重新选择范围或按 Esc 重新编辑';
          return;
        }
        await this.write(
          () =>
            this.api.createRequest({
              board_id: board.board_id,
              node_id: node.id,
              instruction: p.text.trim(),
              scope_label: this.scopeLabel,
              ...(error && { error_case_index: p.scope - 1, target_message: error.message }),
            }),
          '已提交修改要求',
        );
      }
    }
  }

  async handle(key: Key) {
    if (typeof key === 'object' && 'kind' in key) return this.mouse(key);
    if (key === 'esc') {
      this.back();
      return;
    }
    if (this.panel && this.modalTooSmall) return;
    if (this.editing) return this.edit(key);
    if (typeof key === 'object' && key.paste) return;
    const k = typeof key === 'string' ? key : key.text;
    const delta =
      k === 'up' || k === 'k'
        ? -1
        : k === 'down' || k === 'j'
          ? 1
          : k === 'pageDown'
            ? 10
            : k === 'pageUp'
              ? -10
              : 0;
    const p = this.panel;
    this.notice = '';
    if (!p) {
      const direction = directions.get(k);
      if (direction) return this.move(direction);
      if (k === 'H' || k === 'L') return this.pan(k === 'H' ? -4 : 4, 0);
      if (k === 'K' || k === 'J') return this.pan(0, k === 'K' ? -2 : 2);
      if ((k === ' ' || k === 'z') && this.row?.node && this.row.branch) {
        const id = this.row.node.id;
        if (!this.collapsedIds.delete(id)) this.collapsedIds.add(id);
        this.scene = undefined;
        this.manualPan = false;
        return;
      }
    }
    if (k === 'tab' || ['1', '2', '3'].includes(k)) {
      this.switchTo(views[k === 'tab' ? cycle(views.indexOf(this.view), 1, 3) : Number(k) - 1]);
      return;
    }
    if (k === '?') {
      this.show(p?.kind === 'help' ? undefined : { kind: 'help' });
      return;
    }
    if (k === '/') {
      this.show({ kind: 'search', text: '', index: 0 });
      return;
    }
    const enter = k === 'enter';
    if (p?.kind === 'search') {
      const hits = p.hits ?? [];
      p.index = Math.max(0, Math.min(hits.length - 1, p.index + delta));
      if (k === 'backspace') {
        p.hits = undefined;
        p.index = 0;
      }
      const hit = hits[p.index];
      if (enter && hit) {
        if (hit.board_id && hit.node_id) this.jump(hit.board_id, hit.node_id);
        else if (hit.anchor) await this.preview('file', [hit.anchor], 0, { standalone: true });
      }
      return;
    }
    if (delta) {
      if (p) this.scroll = Math.max(0, Math.min(this.scroll + delta, this.maxScroll));
      else this.pan(0, delta);
      return;
    }
    if (p?.kind === 'help') return;
    // A code-only search hit has no board node. Never review or mark the row behind it.
    if ((p?.kind === 'file' || p?.kind === 'diff') && p.standalone) {
      if (k === 'g' || k === 'v')
        return this.preview(k === 'g' ? 'diff' : 'file', p.sources, 0, { standalone: true });
      if (['r', 'a', 'x'].includes(k)) this.notice = '请先在地图中选择要操作的步骤';
      return;
    }
    if (k === 'e' && this.row?.run) {
      this.toggleSpans();
      this.scroll = 0;
      return;
    }
    if (enter && !p) {
      this.enter();
      return;
    }
    if (k === 'd' && this.row) {
      this.show(p?.kind === 'detail' ? undefined : { kind: 'detail' });
      return;
    }
    if (this.data.is_demo && ['r', 'a', 'x', 'R'].includes(k)) {
      this.notice = readOnly;
      return;
    }
    if (k === 'R') return this.write(() => this.api.rescan(), '已重新扫描');
    if ((k === '[' || k === ']') && (p?.kind === 'file' || p?.kind === 'diff')) {
      const i = cycle(p.index, k === '[' ? -1 : 1, p.sources.length);
      return p.kind === 'file'
        ? this.preview('file', p.sources, i)
        : this.preview('diff', p.sources, i, { review: p.review, base: p.base });
    }
    const review = p?.kind === 'diff' ? p.review : this.review;
    if (['a', 'x', 'r'].includes(k) && !this.canWriteTarget(undefined, review)) return;
    const { board, node } = this.row ?? {};
    if (!board || !node) return;
    if (k === 'n' && this.reviews.length) {
      this.reviewId = this.reviews[cycle(this.reviews.indexOf(this.review!), 1, this.reviews.length)].id;
      this.show({ kind: 'detail' });
    }
    if (k === 'a' || k === 'x') {
      if (!review) {
        this.notice = '没有待确认的改动';
        return;
      }
      return this.write(
        () => this.api.updateRequest(review, k === 'a' ? 'done' : 'open'),
        k === 'a' ? '已确认通过' : '已退回修改',
      );
    }
    if (k === 'r') {
      const target = { board, node };
      const draft = this.drafts.get(targetKey(target));
      const scope =
        draft && draft.error === JSON.stringify(node.error_cases?.[draft.scope - 1]) ? draft.scope : 0;
      this.show({ kind: 'compose', target, scope, text: draft?.text ?? '' });
    }
    const info = this.data.node_freshness[nodeKey(board, node)];
    const sources = info?.resolved_anchors?.length ? info.resolved_anchors : (node.anchors ?? []);
    if (k === 'v') return this.preview('file', sources);
    if (k === 'g') {
      const paths = review?.files_changed?.length
        ? review.files_changed
        : (review?.anchors?.length ? review.anchors : sources)
            .filter((a) => a.kind !== 'directory')
            .map((a) => a.path);
      return this.preview(
        'diff',
        [...new Set(paths)].map((path) => ({ path })),
        0,
        { review, base: review?.base_commit || info?.baseline_commit || board.synced_at_commit },
      );
    }
  }
}
