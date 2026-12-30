import { ApiError, type Client } from './client.js';
import { backspace } from './width.js';
import type { Key, Mouse } from './input.js';
import type { CanvasScene, HitRect, HitTarget, NavDir, RenderedViewport } from './canvasTypes.js';
import { buildArchScene, buildJourneyScene, buildWorkScene, focusScroll, neighborOf } from './layout.js';
import {
  changeRows,
  fullyStaged,
  gitState,
  fileKey,
  gitSize,
  gitTabs,
  hasWorkingChange,
  moduleChanges,
  primaryModule,
  treeFiles,
  treeRows,
  type ChangeCounts,
  type ChangeRow,
  type GitTab,
  type TreePanel,
  type TreeRow,
} from './git.js';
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
  type GitFileEntry,
  type GitStatus,
  type ModuleRef,
  tabViews,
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
      /** Panel to return to on Esc (the file tree). */
      parent?: Panel;
    }
  | {
      kind: 'diff';
      sources: Source[];
      index: number;
      base?: string;
      review?: Mark;
      data?: Diff;
      standalone?: boolean;
      parent?: Panel;
    }
  | TreePanel
  | { kind: 'commit'; text: string }
  | {
      kind: 'confirm';
      action: 'discard';
      path: string;
      untracked: boolean;
      /** What the file looked like when the user was asked (`XY`). */
      code: string;
      branch: string | null;
      head: string | null;
      /** Set while y re-reads the status: a repeated y is ignored. */
      checking?: boolean;
    }
  | { kind: 'confirm'; action: 'push'; branch: string; head: string | null; checking?: boolean };
const lostWrite = '未收到确认，请核对最新状态；未自动重试';
const gitCodes: Record<string, string> = {
  NOT_A_GIT_REPO: '当前项目不是 Git 仓库',
};
const unsupported = '项目服务暂不支持 Git 工作台，请更新 glasspipe 后重试';
/** The service answers an unknown route with `Not found: <METHOD> <path>`. */
const missingRoute = (e: ApiError) => e.status === 404 && /^Not found: [A-Z]+ \//.test(e.message);
function gitError(e: unknown) {
  if (e instanceof ApiError) {
    // Only a missing route means an older service; a 404 for a commit or file is real.
    if (missingRoute(e)) return unsupported;
    return gitCodes[e.code] ?? e.message;
  }
  return e instanceof Error ? e.message : '请求失败';
}
const validStatus = (v: unknown): v is GitStatus =>
  !!v && typeof v === 'object' && typeof (v as GitStatus).is_git === 'boolean' && Array.isArray((v as GitStatus).files ?? []);
const readOnly = '示例项目只读，无法修改。';
/** Paths to unstage: a staged rename also unstages its original path (its staged deletion). */
function unstagePaths(files: GitFileEntry[]) {
  return [...new Set(files.flatMap((f) => (f.index === 'R' && f.orig_path ? [f.path, f.orig_path] : [f.path])))];
}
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
  /** Clickable footer hints, filled by the renderer. */
  footerHits: (Rect & { key: Key })[] = [];
  git = gitState();
  /** Called after background work (Git status, previews) so the terminal can repaint. */
  changed?: () => void;
  private gitTimer?: NodeJS.Timeout;
  /** Bumped by every status read and every write: an older read never lands afterwards. */
  private gitToken = 0;
  private previewToken = 0;
  /** Latest request per list: an older reply never overwrites a newer one. */
  private listToken: Record<'branches' | 'log', number> = { branches: 0, log: 0 };
  /** Lists being read now: a second read in the same round waits for the first. */
  private listLoad: Partial<Record<'branches' | 'log', Promise<void>>> = {};
  /** The branches + log refresh running now, with the round and write count it started in. */
  private listRefresh?: { id: string; load: Promise<unknown> };
  /** Successful and failed writes so far: a refresh started before a write is not shared after it. */
  private writes = 0;
  /**
   * Bumped when the status shows the branch, HEAD or tracking moved: list reads started
   * before that describe another repository state and are void (never shared, never applied).
   */
  private listVersion = 0;
  /** Entering or leaving the workbench, or disposing, ends a round: its late replies are dropped. */
  private gitRound = 0;
  /** The preview read in flight, so a one-frame render can wait for it. */
  private previewLoad?: Promise<void>;
  /** Bumped by every fresh status: file diff previews read before it are out of date. */
  private statusEpoch = 0;
  /** The last status read failed: what is on screen may be out of date. */
  gitStale = false;
  private changeCache?: { status?: GitStatus; boards: Snapshot['boards']; rows: ChangeRow[]; counts: ChangeCounts };
  private treeCache?: { key: unknown[]; rows: TreeRow[] };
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
    const p = this.panel;
    return (
      !this.modalTooSmall &&
      (p?.kind === 'compose' ||
        p?.kind === 'commit' ||
        (p?.kind === 'tree' && p.filtering) ||
        (p?.kind === 'search' && !p.hits))
    );
  }
  private get gitApi(): Partial<Client> {
    return this.api;
  }
  private get changeState() {
    const status = this.git.status;
    const c = this.changeCache;
    if (c && c.status === status && c.boards === this.data.boards) return c;
    return (this.changeCache = {
      status,
      boards: this.data.boards,
      rows: changeRows(status, this.data.boards),
      counts: moduleChanges(status),
    });
  }
  /** 变更 list: module group headers followed by their files. */
  get gitChanges() {
    return this.changeState.rows;
  }
  /** Uncommitted file counts per map card (empty until Git status is known). */
  get gitCounts() {
    return this.changeState.counts;
  }
  get treeList(): TreeRow[] {
    const p = this.panel;
    if (p?.kind !== 'tree') return [];
    const key = [p.data, this.git.status, this.data, p.mode, p.filter, [...p.folded].join('\n')];
    if (this.treeCache && this.treeCache.key.every((v, i) => v === key[i])) return this.treeCache.rows;
    const rows = treeRows(treeFiles(p.data, this.data, this.git.status), p.mode, p.filter, p.folded, this.data.boards);
    this.treeCache = { key, rows };
    return rows;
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
    // Snapshots and activity frames follow edits on disk: refresh the Git marks soon.
    this.scheduleGit();
  }
  /** Entering the Git workbench resolves once its first status and list are read. */
  private switchTo(view: View): Promise<void> | undefined {
    this.resetCamera();
    // Leaving the workbench ends its round: late list and preview replies are dropped.
    if (this.view === 'git' && view !== 'git') {
      this.gitRound++;
      if (this.git.preview && this.git.preview.data === undefined && !this.git.preview.error) this.git.preview = undefined;
    }
    this.view = view;
    this.stack = [];
    this.reviewId = this.activeRun = undefined;
    this.show();
    this.rebuild();
    if (view === 'git') return this.enterGit();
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
    const p = this.panel;
    if (p?.kind === 'tree' && (p.filtering || p.filter)) {
      p.filtering = false;
      p.filter = '';
      p.index = 0;
      return;
    }
    if (p && (p.kind === 'file' || p.kind === 'diff') && p.parent) this.show(p.parent);
    else if (p) this.show();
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
    const input = { ...size, board, selectedId: this.row?.node?.id, changes: this.gitCounts };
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
  private async mouse({ action, col, row }: Mouse) {
    if (col < 0 || col >= this.width || row < 0 || row >= this.height + 3) return;
    if (action !== 'click') {
      const horizontal = action === 'wheelLeft' || action === 'wheelRight';
      const delta = action === 'wheelUp' || action === 'wheelLeft' ? -3 : 3;
      const p = this.panel;
      if (p && horizontal) return;
      if (p?.kind === 'tree') {
        p.index = Math.max(0, Math.min(p.index + Math.sign(delta), this.treeList.length - 1));
        return;
      }
      if (!p && this.view === 'git') {
        if (horizontal) return;
        const g = this.git;
        const pane = g.pane;
        if (pane && contains(pane, col, row)) {
          g.diffScroll = Math.max(0, Math.min(g.diffScroll + delta, g.diffMax));
          return;
        }
        const panel = g.panels.find((p) => contains(p, col, row));
        // Only a list moves: the status box and space outside the boxes ignore the wheel.
        if (!panel) return;
        if (panel.tab === g.tab) return this.gitMove(Math.sign(delta));
        // Another panel scrolls its own list without taking focus or moving the selection.
        const size = gitSize(g, this.gitChanges.length)[panel.tab];
        const view = Math.max(1, panel.height - 2);
        g.listScroll[panel.tab] = Math.max(0, Math.min(g.listScroll[panel.tab] + Math.sign(delta), Math.max(0, size - view)));
        return;
      }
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
    // Footer hints are buttons: a click sends the key they name. Map panels keep their
    // click-outside-to-close behaviour; the workbench's own overlays take the click.
    const p = this.panel;
    const hint = this.footerHits.find((h) => contains(h, col, row));
    if (hint && (!p || p.kind === 'tree' || p.kind === 'commit' || p.kind === 'confirm'))
      return this.handle(hint.key);
    if (p?.kind === 'tree' && this.modal && contains(this.modal.box, col, row) && !contains(this.modal.close, col, row)) {
      const hit = p.hits[row - this.modal.box.y - 1];
      if (hit === 'mode') return this.treeMode(p);
      if (typeof hit !== 'number') return;
      const again = p.index === hit;
      p.index = hit;
      if (again) return this.treeKey(p, 'enter');
      return;
    }
    if (p) {
      if (this.modal && (!contains(this.modal.box, col, row) || contains(this.modal.close, col, row)))
        this.show();
      return;
    }
    this.notice = '';
    const tab = this.tabs.find((t) => contains(t, col, row));
    if (tab) return this.switchTo(tab.view);
    if (this.view === 'git') return this.gitClick(col, row);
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
    options: { review?: Mark; base?: string; standalone?: boolean; parent?: Panel } = {},
  ) {
    if (!sources.length) {
      this.notice = '此步骤还没有关联文件';
      return;
    }
    const p: Panel =
      kind === 'file'
        ? { kind, sources, index, standalone: options.standalone, parent: options.parent }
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

  async handle(key: Key): Promise<void> {
    if (typeof key === 'object' && 'kind' in key) return this.mouse(key);
    if (key === 'esc') {
      this.back();
      return;
    }
    if (this.panel && this.modalTooSmall) return;
    const open = this.panel;
    if (open?.kind === 'commit' || (open?.kind === 'tree' && open.filtering)) return this.gitEdit(open, key);
    if (this.editing) return this.edit(key);
    if (typeof key === 'object' && key.paste) return;
    const k = typeof key === 'string' ? key : key.text;
    // Like the map views: a new key replaces the last message with the key hints.
    if (open?.kind === 'confirm' || open?.kind === 'tree' || k === '4' || k === 'f' || (this.view === 'git' && !open))
      this.notice = '';
    if (open?.kind === 'confirm') {
      if (k === 'y' || k === 'Y') return this.confirm(open);
      if (k === 'n' || k === 'N') this.show();
      return;
    }
    if (open?.kind === 'tree') return this.treeKey(open, k);
    if (k === '4') return this.switchTo('git');
    if (k === 'f' && (!open || open.kind === 'help' || open.kind === 'detail')) return this.openTree();
    if (this.view === 'git' && !open && (await this.gitKey(k))) return;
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
      this.switchTo(k === 'tab' ? views[cycle(views.indexOf(this.view), 1, 3)] : tabViews[Number(k) - 1]);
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
        return this.preview(k === 'g' ? 'diff' : 'file', p.sources, 0, { standalone: true, parent: p.parent });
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

  // ---------------------------------------------------------------------------
  // V1.5 Git workbench ([4 Git]) and file tree (f)
  // ---------------------------------------------------------------------------
  dispose() {
    clearTimeout(this.gitTimer);
    this.gitTimer = undefined;
    this.gitRound++;
  }
  /**
   * Waits for the preview being read (for `--once`): the selected diff or commit is in the
   * frame instead of its loading text. Gives up after `timeout` ms; never throws.
   */
  /** A preview read is still running (for the one-frame notice). */
  get previewPending() {
    return !!this.previewLoad;
  }
  async settlePreview(timeout = 5000) {
    if (timeout <= 0) return;
    for (let i = 0; i < 3 && this.previewLoad; i++) {
      const load = this.previewLoad;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((r) => (timer = setTimeout(r, timeout)));
      await Promise.race([load.catch(() => {}), late]);
      clearTimeout(timer);
      if (this.previewLoad === load) break;
    }
  }
  /** Debounced, non-blocking status refresh after live updates. */
  scheduleGit(delay = 300) {
    if (!this.gitApi.gitStatus) return;
    clearTimeout(this.gitTimer);
    this.gitTimer = setTimeout(() => {
      this.gitTimer = undefined;
      void this.refreshGit().then(() => this.changed?.());
    }, delay);
    this.gitTimer.unref?.();
  }
  /** Reads the Git status now. Errors only show inside the workbench; the badge just hides. */
  async refreshGit() {
    const read = this.gitApi.gitStatus;
    if (!read) return;
    const token = ++this.gitToken;
    try {
      const status = await read.call(this.api);
      if (token !== this.gitToken) return;
      if (validStatus(status)) this.setStatus(status);
      else this.statusFailed('Git 状态格式不正确');
    } catch (e) {
      if (token === this.gitToken) this.statusFailed(gitError(e));
    }
  }
  /** Keeps the last status on screen, marked out of date; confirmations bound to it close. */
  private statusFailed(error: string) {
    this.git.errors.changes = error;
    this.gitStale = true;
    const p = this.panel;
    if (p?.kind === 'confirm' && !this.writing) {
      this.show();
      this.notice = '无法确认 Git 状态，已取消操作，请稍后重试';
    }
  }
  private setStatus(status: GitStatus) {
    const g = this.git;
    const before = this.gitChanges[g.index.changes]?.key;
    const old = g.status;
    g.status = status;
    g.epoch++;
    // The branch, HEAD or tracking moved under the lists: they describe another state now.
    const moved =
      !!old && (old.branch !== status.branch || old.head !== status.head || old.ahead !== status.ahead || old.behind !== status.behind || old.detached !== status.detached);
    if (moved) {
      if (g.branches) g.stale.branches = true;
      if (g.log) g.stale.log = true;
      // Reads already in flight saw the old state: drop them, so their late replies cannot
      // overwrite the new lists or clear the stale marks.
      this.listVersion++;
      this.listToken.branches++;
      this.listToken.log++;
      delete this.listLoad.branches;
      delete this.listLoad.log;
      if (this.view === 'git') void this.refreshLists().then(() => this.changed?.());
    }
    this.gitStale = false;
    this.statusEpoch++;
    delete g.errors.changes;
    this.recheckConfirm(status);
    const rows = this.gitChanges;
    const at = rows.findIndex((r) => r.key === before);
    // First look: select the first file so its diff shows at once, not a group header.
    const first = Math.max(0, rows.findIndex((r) => r.kind === 'file'));
    g.index.changes = at >= 0 ? at : before === undefined ? first : Math.min(g.index.changes, Math.max(0, rows.length - 1));
    // The map cards carry change badges: redraw them with the new counts.
    if (this.view !== 'git') this.scene = undefined;
    else void this.loadPreview().then(() => this.changed?.());
  }
  /** An open discard or push confirmation is void once its branch, HEAD or file changed. */
  private recheckConfirm(status: GitStatus) {
    const p = this.panel;
    if (p?.kind !== 'confirm' || this.writing) return;
    const branch = status.detached ? null : status.branch;
    let changed = branch !== p.branch || status.head !== p.head;
    if (p.action === 'discard') {
      const f = status.files.find((x) => x.path === p.path);
      changed ||= !f || !hasWorkingChange(f) || f.index + f.working !== p.code;
    }
    if (!changed) return;
    this.show();
    this.notice =
      p.action === 'push' ? '分支或提交已变化，已取消推送，请重新确认' : `${p.path} 的状态已变化，已取消丢弃，请重新确认`;
  }
  private async enterGit() {
    const g = this.git;
    g.diffScroll = 0;
    const round = ++this.gitRound;
    // A placeholder from an earlier round has no read behind it any more.
    if (g.preview && g.preview.data === undefined && !g.preview.error) g.preview = undefined;
    if (!this.gitApi.gitStatus) g.errors.changes = unsupported;
    // Every left panel is on screen at once: start status, branches and log together, and
    // redraw as each one lands (a click must never act on a list the screen does not show).
    const status = this.refreshGit().then(() => round === this.gitRound && this.changed?.());
    await Promise.all([status, this.refreshLists()]);
    if (round === this.gitRound && this.view === 'git') await this.loadPreview();
  }
  /**
   * Re-reads branches and the log, concurrently. Callers of the same round and token share one
   * refresh (a write's own refresh and a moved-HEAD refresh never read twice).
   */
  private refreshLists(): Promise<unknown> {
    // Only a refresh still running, started in this round with no write and no moved HEAD
    // since, is shared.
    const id = `${this.gitRound}:${this.writes}:${this.listVersion}`;
    if (this.listRefresh?.id === id) return this.listRefresh.load;
    const load: Promise<unknown> = Promise.all([this.loadTab('branches', true), this.loadTab('log', true)]).finally(() => {
      if (this.listRefresh?.load === load) this.listRefresh = undefined;
    });
    this.listRefresh = { id, load };
    return load;
  }
  /**
   * Reads one list. Requests of the same round are shared; only the latest reply of the
   * current round may change the list, its selection or its error. A failed refresh keeps the
   * old list on screen, marked out of date.
   */
  private loadTab(tab: GitTab, fresh = false): Promise<void> {
    if (tab === 'changes') return Promise.resolve();
    const running = this.listLoad[tab];
    if (running && !fresh) return running;
    const load = this.readList(tab).finally(() => {
      if (this.listLoad[tab] === load) delete this.listLoad[tab];
    });
    this.listLoad[tab] = load;
    return load;
  }
  private async readList(tab: 'branches' | 'log') {
    const g = this.git;
    const api = this.gitApi;
    if (!(tab === 'branches' ? api.gitBranches : api.gitLog)) {
      g.errors[tab] = unsupported;
      return;
    }
    const token = ++this.listToken[tab];
    const round = this.gitRound;
    const version = this.listVersion;
    const mine = () => token === this.listToken[tab] && round === this.gitRound && version === this.listVersion;
    try {
      if (tab === 'branches') {
        const data = await api.gitBranches!.call(this.api);
        if (!mine()) return;
        // First read: start on the current branch. Later reads keep the selection by name.
        const name = g.branches ? g.branches.branches[g.index.branches]?.name : undefined;
        g.branches = data;
        const kept = name === undefined ? -1 : data.branches.findIndex((b) => b.name === name);
        g.index.branches = kept >= 0 ? kept : Math.max(0, data.branches.findIndex((b) => b.current));
      } else {
        const data = await api.gitLog!.call(this.api, 30);
        if (!mine()) return;
        const hash = g.log?.commits[g.index.log]?.hash;
        g.log = data;
        const kept = hash === undefined ? -1 : data.commits.findIndex((c) => c.hash === hash);
        g.index.log = kept >= 0 ? kept : Math.min(g.index.log, Math.max(0, data.commits.length - 1));
        // Another commit is selected now: its title must never sit over the old commit's diff.
        const now = data.commits[g.index.log]?.hash;
        if (now !== hash && this.view === 'git' && g.tab === 'log') {
          g.preview = undefined;
          void this.loadPreview();
        }
      }
      g.epoch++;
      delete g.errors[tab];
      delete g.stale[tab];
    } catch (e) {
      if (!mine()) return;
      g.errors[tab] = gitError(e);
      if (tab === 'branches' ? g.branches : g.log) g.stale[tab] = true;
    }
  }
  private async switchGitTab(tab: GitTab) {
    const g = this.git;
    g.tab = tab;
    g.diffScroll = 0;
    g.preview = undefined;
    // Panels keep their own scroll and selection; a panel never loaded or out of date is read now.
    if (tab !== 'changes' && (!(tab === 'branches' ? g.branches : g.log) || g.stale[tab])) await this.loadTab(tab);
    if (this.view === 'git' && g.tab === tab) await this.loadPreview();
  }
  private selectedChange() {
    return this.gitChanges[this.git.index.changes];
  }
  /** Diff side shown for a file: the one chosen with `t`, else working tree first. */
  private sideOf(f: GitFileEntry) {
    const side = this.git.side;
    if (side?.path === f.path && (side.staged ? f.staged : hasWorkingChange(f))) return side.staged;
    return !hasWorkingChange(f);
  }
  private loadPreview(): Promise<void> {
    if (this.view !== 'git') return Promise.resolve();
    const g = this.git;
    // A read of the same preview is already running in this round: share it (a one-frame
    // render waits on it).
    const p = g.preview;
    if (this.previewLoad && p && p.round === this.gitRound && p.data === undefined && !p.error && p.key === this.previewKey())
      return this.previewLoad;
    const load = this.readPreview().finally(() => {
      if (this.previewLoad === load) this.previewLoad = undefined;
    });
    this.previewLoad = load;
    return load;
  }
  /** The key the selected item's preview would be read under, if it has one. */
  previewKey() {
    const g = this.git;
    if (g.tab === 'changes') {
      const row = this.selectedChange();
      if (row?.kind !== 'file') return;
      const staged = this.sideOf(row.file);
      return `f:${row.file.path}:${staged}:${row.file.index}${row.file.working}:${this.statusEpoch}`;
    }
    if (g.tab === 'log') {
      const c = g.log?.commits[g.index.log];
      return c && `c:${c.hash}`;
    }
  }
  private async readPreview() {
    const g = this.git;
    const round = this.gitRound;
    let key: string | undefined, load: (() => Promise<unknown>) | undefined, staged: boolean | undefined;
    const api = this.gitApi;
    if (g.tab === 'changes') {
      const row = this.selectedChange();
      if (row?.kind === 'file') {
        staged = this.sideOf(row.file);
        const path = row.file.path;
        // A file keeps its XY while its content changes: each fresh status starts a new read.
        key = this.previewKey();
        load = api.gitDiff ? () => api.gitDiff!.call(this.api, { path, staged }) : () => this.api.diff(path);
      }
    } else if (g.tab === 'log') {
      const c = g.log?.commits[g.index.log];
      if (c) {
        key = this.previewKey();
        load = api.gitDiff ? () => api.gitDiff!.call(this.api, { commit: c.hash }) : undefined;
      }
    }
    if (!key) {
      g.preview = undefined;
      return;
    }
    // Reuse only a preview that has its data. A failed one is retried; a placeholder whose read
    // was dropped (another round) is read again. Commits are keyed by full hash.
    if (g.preview?.key === key && g.preview.data !== undefined && !g.preview.error) return;
    if (g.preview?.key === key && g.preview.round === round && this.previewLoad && g.preview.data === undefined && !g.preview.error) return;
    g.diffScroll = 0;
    const preview: NonNullable<typeof g.preview> = { key, staged, round };
    g.preview = preview;
    if (!load) {
      preview.error = '项目服务暂不支持查看提交差异';
      return;
    }
    const token = ++this.previewToken;
    try {
      const data = (await load()) as NonNullable<typeof preview.data>;
      if (token === this.previewToken && g.preview === preview && round === this.gitRound) preview.data = data;
    } catch (e) {
      if (token === this.previewToken && g.preview === preview && round === this.gitRound) preview.error = gitError(e);
    }
    if (round === this.gitRound) this.changed?.();
  }
  private gitMove(delta: number) {
    const g = this.git;
    const size =
      g.tab === 'changes' ? this.gitChanges.length : g.tab === 'branches' ? (g.branches?.branches.length ?? 0) : (g.log?.commits.length ?? 0);
    if (!size) return;
    const next = Math.max(0, Math.min(g.index[g.tab] + delta, size - 1));
    if (next === g.index[g.tab]) return;
    g.index[g.tab] = next;
    g.side = undefined;
    return this.loadPreview();
  }
  /** The key the current data gives a list row: what the screen must still show to act on it. */
  private rowKey(tab: GitTab, index: number): string | undefined {
    const g = this.git;
    if (tab === 'changes') {
      const r = this.gitChanges[index];
      if (!r) return;
      return r.kind === 'group' ? `${r.key}|${r.files.map((x) => fileKey(x.path, x)).join(',')}` : fileKey(r.key, r.file);
    }
    if (tab === 'branches') {
      const b = g.branches?.branches[index];
      return b && `b:${b.name}@${b.head}`;
    }
    const c = g.log?.commits[index];
    return c && `c:${c.hash}`;
  }
  /**
   * Clicks act on what was drawn, never on whatever now sits at that index. A row whose key or
   * data epoch no longer matches is refused: nothing is written, the screen is redrawn and the
   * user is asked to click again.
   */
  private async gitClick(col: number, row: number) {
    const g = this.git;
    const tab = g.tabs.find((t) => contains(t, col, row));
    if (tab) return tab.tab === g.tab ? undefined : this.switchGitTab(tab.tab);
    const item = g.rows.find((r) => contains(r, col, row));
    if (!item) {
      // A list panel's frame, title or empty space focuses it.
      const panel = g.panels.find((p) => contains(p, col, row));
      if (panel && panel.tab !== g.tab) return this.switchGitTab(panel.tab);
      return;
    }
    if (item.epoch !== g.epoch || this.rowKey(item.tab, item.index) !== item.key) {
      g.rows = [];
      this.notice = '列表已更新，请重新点击';
      this.changed?.();
      return;
    }
    const onCheck = !!item.check && contains(item.check, col, row);
    // A checkbox writes: decide the plan from the verified row, before any await.
    const plan = onCheck ? this.checkPlan(item.index) : undefined;
    if (onCheck && !plan) return;
    if (item.tab !== g.tab) {
      // Another panel: focus it and select the row in one click.
      g.tab = item.tab;
      g.diffScroll = 0;
      g.preview = undefined;
      g.index[item.tab] = item.index;
      g.side = undefined;
      if (plan) {
        void this.loadPreview();
        return this.runStage(plan);
      }
      return this.loadPreview();
    }
    if (plan) {
      g.index[g.tab] = item.index;
      g.side = undefined;
      void this.loadPreview();
      return this.runStage(plan);
    }
    // The selected row again acts like Enter: it is the same row because its key matched.
    const again = g.index[g.tab] === item.index;
    g.index[g.tab] = item.index;
    g.side = undefined;
    if (again) return void (await this.gitKey('enter'));
    return this.loadPreview();
  }
  /** What a checkbox click would write, or why it must not (stale status, a group header). */
  private checkPlan(index: number) {
    const target = this.gitChanges[index];
    if (!target || target.kind !== 'file') return;
    if (this.gitStale || !this.git.status) {
      this.notice = '无法确认 Git 状态，未暂存，请稍后重试';
      void this.refreshGit().then(() => this.changed?.());
      return;
    }
    return this.stagePlan(target);
  }
  /** Keys of the workbench. Returns false for keys that keep their global meaning. */
  private async gitKey(k: string): Promise<boolean> {
    const g = this.git;
    const move = k === 'up' || k === 'k' ? -1 : k === 'down' || k === 'j' ? 1 : 0;
    if (move) {
      await this.gitMove(move);
      return true;
    }
    const scroll = k === 'J' ? 3 : k === 'K' ? -3 : k === 'pageDown' ? 10 : k === 'pageUp' ? -10 : 0;
    if (scroll) {
      g.diffScroll = Math.max(0, Math.min(g.diffScroll + scroll, g.diffMax));
      return true;
    }
    if (k === 'tab') {
      await this.switchGitTab(gitTabs[cycle(gitTabs.indexOf(g.tab), 1, gitTabs.length)]);
      return true;
    }
    if (k === 'b' || k === 'l') {
      await this.switchGitTab(k === 'b' ? 'branches' : 'log');
      return true;
    }
    if (k === 'P') {
      const st = g.status;
      if (!st?.is_git) return true;
      if (this.gitStale) this.notice = '无法确认 Git 状态，请稍后重试';
      else if (!st.branch || st.detached) this.notice = '当前不在任何分支上，无法推送';
      else this.show({ kind: 'confirm', action: 'push', branch: st.branch, head: st.head });
      return true;
    }
    if (g.tab === 'branches') {
      const b = g.branches?.branches[g.index.branches];
      if (k === 'enter' && b) {
        // An out-of-date list may name a branch that moved, or think another one is current.
        if (g.stale.branches || this.gitStale) {
          this.notice = '分支列表可能已过期，正在刷新，请刷新后再切换';
          // Status first (a failed one blocks every write), then the lists.
          void (this.gitStale ? this.refreshGit() : Promise.resolve())
            .then(() => (g.stale.branches ? this.loadTab('branches', true) : undefined))
            .then(() => this.changed?.());
        } else if (b.current) this.notice = `已在分支 ${b.name} 上`;
        else
          await this.gitWrite(
            (api) => api.gitCheckout?.call(this.api, b.name),
            `已切换到分支 ${b.name}`,
          );
        return true;
      }
      return ['enter', 's', 'S', 'c', 'u', 'v', 'r', 't'].includes(k);
    }
    if (g.tab === 'log') {
      const c = g.log?.commits[g.index.log];
      if (k === 'enter' && c) {
        const m = primaryModule(this.data.boards, c.modules);
        if (m) this.jumpModule(m);
        else this.notice = '这次提交没有关联的架构模块';
        return true;
      }
      return ['enter', 's', 'S', 'c', 'u', 'v', 'r', 't'].includes(k);
    }
    const row = this.selectedChange();
    // Every write from this panel needs a status the screen can trust.
    if ((k === 's' || k === ' ' || k === 'S' || k === 'c') && (this.gitStale || !g.status)) {
      this.notice = '无法确认 Git 状态，未执行，正在刷新，请稍后重试';
      void this.refreshGit().then(() => this.changed?.());
      return true;
    }
    if (k === 's' || k === ' ') {
      const plan = row && this.stagePlan(row);
      if (plan) await this.runStage(plan);
      return true;
    }
    if (k === 'S') {
      const st = g.status;
      if (!st?.files.length) this.notice = '没有可暂存的改动';
      else if (st.files.every(fullyStaged))
        await this.gitWrite((api) => api.gitUnstage?.call(this.api, { all: true }), '已取消暂存全部文件');
      else await this.gitWrite((api) => api.gitStage?.call(this.api, { all: true }), '已暂存全部改动');
      return true;
    }
    if (k === 'c') {
      if (!g.status?.staged_count) this.notice = '请先按 s 暂存改动';
      else this.show({ kind: 'commit', text: '' });
      return true;
    }
    if (!row) return ['enter', 'u', 'v', 'r', 't'].includes(k);
    const module = row.module ?? (row.kind === 'file' ? primaryModule(this.data.boards, row.file.modules) : undefined);
    if (k === 'u') {
      if (row.kind === 'group') this.notice = '请选中单个文件再丢弃改动';
      else if (!hasWorkingChange(row.file)) this.notice = '这个文件没有未暂存的改动';
      else if (this.gitStale) this.notice = '无法确认 Git 状态，请稍后重试';
      else {
        const st = g.status!;
        this.show({
          kind: 'confirm',
          action: 'discard',
          path: row.file.path,
          untracked: row.file.untracked,
          code: row.file.index + row.file.working,
          branch: st.detached ? null : st.branch,
          head: st.head,
        });
      }
      return true;
    }
    if (k === 't') {
      if (row.kind === 'file' && row.file.staged && hasWorkingChange(row.file)) {
        g.side = { path: row.file.path, staged: !this.sideOf(row.file) };
        await this.loadPreview();
      }
      return true;
    }
    if (k === 'v' || (k === 'enter' && !module && row.kind === 'file')) {
      if (row.kind === 'file') await this.preview('file', [{ path: row.file.path }], 0, { standalone: true });
      return true;
    }
    if (k === 'enter') {
      if (module) this.jumpModule(module);
      return true;
    }
    if (k === 'r') {
      if (!module) this.notice = '这个文件还没有关联的架构模块';
      else if (this.jumpModule(module)) await this.handle({ text: 'r' });
      return true;
    }
    if (k === 'g') return true;
    return false;
  }
  /** Shows a module on its map, selected. Returns false when the map does not have it. */
  private jumpModule(m: ModuleRef) {
    const node = this.data.boards[m.board_id]?.nodes.find((n) => n.id === m.node_id);
    if (!node) {
      this.notice = `地图中暂未找到模块「${m.title || m.node_id}」`;
      return false;
    }
    this.jump(m.board_id, m.node_id);
    return true;
  }
  /**
   * What `s` does to a row, fixed at the moment of the key or click. Not all staged: stage the
   * files with working-tree changes (only those are valid for `git add`). All staged: unstage
   * them, with a staged rename's original path so its deletion is unstaged too.
   */
  private stagePlan(row: ChangeRow) {
    const files = row.kind === 'group' ? row.files : [row.file];
    const what = (n: number) => (row.kind === 'group' ? `「${row.title}」的 ${n} 个文件` : row.file.path);
    if (files.every(fullyStaged)) {
      const paths = unstagePaths(files);
      return { unstage: true, paths, success: `已取消暂存 ${what(files.length)}` };
    }
    const paths = [...new Set(files.filter(hasWorkingChange).map((f) => f.path))];
    return { unstage: false, paths, success: `已暂存 ${what(paths.length)}` };
  }
  private runStage(plan: { unstage: boolean; paths: string[]; success: string }) {
    if (!plan.paths.length) return;
    const paths = plan.paths;
    return this.gitWrite(
      (api) => (plan.unstage ? api.gitUnstage : api.gitStage)?.call(this.api, { paths }),
      plan.success,
    );
  }
  private async confirm(p: Extract<Panel, { kind: 'confirm' }>) {
    if (this.writing) return;
    if (this.data.is_demo) {
      this.notice = readOnly;
      return;
    }
    // The confirmation was for one branch, HEAD and file state: check that it still holds.
    const read = this.gitApi.gitStatus;
    if (!read) {
      this.show();
      this.notice = unsupported;
      return;
    }
    // One check per confirmation: a second y while it runs is ignored.
    if (p.checking) return;
    p.checking = true;
    const token = ++this.gitToken;
    let status: GitStatus;
    const cancel = (why: string) => {
      if (this.panel === p) this.show();
      this.notice = why;
    };
    try {
      const fresh = await read.call(this.api);
      if (!validStatus(fresh)) throw new Error('Git 状态格式不正确');
      status = fresh;
    } catch (e) {
      if (this.panel === p) cancel(`无法确认 Git 状态（${gitError(e)}），已取消，请重新确认`);
      return;
    }
    if (this.panel !== p) return;
    // Another status read started meanwhile: this reply is no longer the latest word on the
    // repository, so it cannot authorise an irreversible write. Cancel and ask again.
    if (token !== this.gitToken) return cancel('Git 状态在确认期间已刷新，已取消，请重新确认');
    this.setStatus(status);
    if (this.panel !== p) return; // closed by recheckConfirm: the target changed
    if (p.action === 'discard')
      return this.gitWrite(
        (api) => api.gitDiscard?.call(this.api, p.path, p.untracked),
        `已丢弃 ${p.path} 的改动`,
      );
    return this.gitWrite(
      (api) => api.gitPush?.call(this.api, { expected_branch: p.branch, expected_head: p.head }),
      `已推送 ${p.branch}`,
      undefined,
      true,
    );
  }
  /**
   * One Git mutation. Never retried; the reply's fresh status replaces ours, and any failure
   * re-reads the status so the screen shows what actually happened.
   */
  private async gitWrite(
    action: (api: Partial<Client>) => Promise<unknown> | undefined,
    success: string,
    after?: () => Promise<unknown>,
    slow = false,
  ) {
    if (this.writing) {
      this.notice = '上一个 Git 操作还在进行，请稍候';
      return;
    }
    if (this.data.is_demo) {
      this.notice = readOnly;
      return;
    }
    const panel = this.panel;
    this.writing = true;
    this.writes++;
    // Writes start a new round of list reads: replies to older ones are dropped.
    this.listToken.branches++;
    this.listToken.log++;
    // Any status read already in flight describes the repository before this write.
    ++this.gitToken;
    this.notice = slow ? '正在推送…' : '正在执行…';
    try {
      const result = (await action(this.gitApi)) as { status?: GitStatus; hash?: string; subject?: string } | undefined;
      ++this.gitToken;
      if (result === undefined) {
        this.notice = unsupported;
        return;
      }
      // Commit and confirm overlays are done; the file tree stays open after staging from it.
      if (panel && panel === this.panel && panel.kind !== 'tree') this.show();
      // The fresh status invalidates file previews (statusEpoch). The lock only covers the write
      // and this status: branches, the log and the preview refresh in the background.
      if (validStatus(result.status)) this.setStatus(result.status);
      else await this.refreshGit();
      this.notice = result.hash ? `已提交 ${result.hash.slice(0, 7)} ${result.subject ?? ''}`.trim() : success;
      void this.afterWrite(after);
    } catch (e) {
      const notice =
        e instanceof ApiError
          ? e.status === 409 && slow
            ? '分支或提交已变化，未推送，请重新确认'
            : gitError(e)
          : lostWrite;
      // Closing the confirmation clears the footer: say what happened after it.
      if (panel?.kind === 'confirm' && panel === this.panel) this.show();
      await this.refreshGit();
      this.notice = notice;
      // The write invalidated list reads still in flight. A list that never arrived would stay
      // "loading" forever: read it again.
      this.restartMissingLists();
    } finally {
      this.writing = false;
    }
  }
  /** Re-reads branches or the log when neither data nor an error is on screen for them. */
  private restartMissingLists() {
    if (this.view !== 'git') return;
    const g = this.git;
    const missing = (['branches', 'log'] as const).filter((t) => !(t === 'branches' ? g.branches : g.log) && !g.errors[t]);
    if (missing.length) void Promise.all(missing.map((t) => this.loadTab(t, true))).then(() => this.changed?.());
  }
  /** Background reads after a write. A failure here is a read failure, never a failed write. */
  private async afterWrite(after?: () => Promise<unknown>) {
    const g = this.git;
    const done = this.notice;
    if (g.branches) g.stale.branches = true;
    if (g.log) g.stale.log = true;
    try {
      await Promise.all([after?.(), this.view === 'git' ? this.refreshLists() : undefined]);
    } catch {
      /* loadTab records its own error */
    }
    if (this.view === 'git') void this.loadPreview();
    // Say so only while the write's own message is still showing; a later key owns the footer.
    if ((g.errors.branches || g.errors.log) && this.notice === done) this.notice = `${done}（分支或提交历史读取失败，显示的可能是旧数据）`;
    this.changed?.();
  }
  private async gitEdit(p: Extract<Panel, { kind: 'commit' } | { kind: 'tree' }>, key: Key) {
    if (typeof key === 'object' && 'kind' in key) return;
    if (this.writing) return;
    this.notice = '';
    const text = p.kind === 'commit' ? p.text : p.filter;
    let next = text;
    if (typeof key === 'object') {
      if (text.length + key.text.length > (p.kind === 'commit' ? 4000 : 200)) {
        this.notice = '内容过长，未追加本次输入';
        return;
      }
      next = text + (p.kind === 'tree' ? key.text.replace(/\s+/g, ' ') : key.text);
    } else if (key === 'backspace') next = backspace(text);
    else if (key === 'tab' && p.kind === 'tree') return this.treeMode(p);
    else if (key === 'enter') {
      if (p.kind === 'tree') {
        p.filtering = false;
        return;
      }
      const message = p.text.trim();
      if (!message) {
        this.notice = '请输入提交说明';
        return;
      }
      // The status may have gone out of date while the box was open: keep the message, refresh,
      // and let the user press Enter again once the status is current. Never committed blind.
      if (this.gitStale || !this.git.status) {
        this.notice = 'Git 状态已过期，未提交；正在刷新，说明已保留，请稍后再按 Enter';
        void this.refreshGit().then(() => this.changed?.());
        return;
      }
      return this.gitWrite((api) => api.gitCommit?.call(this.api, message), '已提交');
    }
    if (p.kind === 'commit') p.text = next;
    else {
      p.filter = next;
      p.index = 0;
    }
  }
  private async openTree() {
    const p: TreePanel = { kind: 'tree', mode: 'module', filter: '', filtering: false, index: 0, scroll: 0, folded: new Set(), hits: [] };
    this.show(p);
    const read = this.gitApi.tree;
    if (!read) p.fallback = true;
    else p.loading = true;
    const status = this.refreshGit();
    if (read)
      try {
        const data = await read.call(this.api);
        if (data && Array.isArray(data.files)) p.data = data;
        else p.fallback = true;
      } catch (e) {
        p.fallback = true;
        p.error = gitError(e);
      } finally {
        p.loading = false;
      }
    await status;
  }
  private treeMode(p: TreePanel) {
    p.mode = p.mode === 'module' ? 'dir' : 'module';
    p.index = p.scroll = 0;
  }
  private statusOf(path: string) {
    return this.git.status?.files.find((f) => f.path === path);
  }
  private async treeKey(p: TreePanel, k: string) {
    const rows = this.treeList;
    const delta = k === 'up' || k === 'k' ? -1 : k === 'down' || k === 'j' ? 1 : k === 'pageDown' ? 10 : k === 'pageUp' ? -10 : 0;
    if (delta) {
      p.index = Math.max(0, Math.min(p.index + delta, rows.length - 1));
      return;
    }
    if (k === 'tab') return this.treeMode(p);
    if (k === '/') {
      p.filtering = true;
      return;
    }
    if (k === '?') return this.show({ kind: 'help' });
    if (['1', '2', '3', '4'].includes(k)) {
      this.switchTo(tabViews[Number(k) - 1]);
      return;
    }
    const row = rows[p.index];
    if (!row) return;
    if (row.kind !== 'file') {
      if (k === 'enter' || k === ' ' || k === 'v' || k === 'left' || k === 'right') {
        const open = k === 'right' ? true : k === 'left' ? false : !row.open;
        if (open) p.folded.delete(row.key);
        else p.folded.add(row.key);
      }
      if (k === 'm' && row.kind === 'group' && row.module) this.jumpModule(row.module);
      return;
    }
    const path = row.file.path;
    if (k === 'enter' || k === 'v') return this.preview('file', [{ path }], 0, { standalone: true, parent: p });
    if (k === 'g') return this.preview('diff', [{ path }], 0, { standalone: true, parent: p });
    if (k === 'm') {
      const m = primaryModule(this.data.boards, row.file.modules);
      if (m) this.jumpModule(m);
      else this.notice = '这个文件还没有关联的架构模块';
      return;
    }
    if (k === 's' || k === ' ') {
      // Staging decisions need a current status; the tree's own marks are only a hint.
      if (!this.git.status || this.gitStale) {
        this.notice = this.gitApi.gitStatus ? '正在刷新 Git 状态，请稍后再试' : unsupported;
        void this.refreshGit().then(() => this.changed?.());
        return;
      }
      const entry = this.statusOf(path);
      if (!entry) {
        this.notice = '这个文件没有改动';
        return;
      }
      if (fullyStaged(entry)) {
        const paths = unstagePaths([entry]);
        return this.gitWrite((api) => api.gitUnstage?.call(this.api, { paths }), `已取消暂存 ${path}`);
      }
      if (!hasWorkingChange(entry)) {
        this.notice = '这个文件没有未暂存的改动';
        return;
      }
      return this.gitWrite((api) => api.gitStage?.call(this.api, { paths: [path] }), `已暂存 ${path}`);
    }
  }
}
