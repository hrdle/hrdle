/**
 * Moving a block, or a window, to another place: beside another block, into
 * another window, or into another session, with its program still running.
 *
 * Rex moves one block only within its own session (`move_block`,
 * `swap_blocks`), and between sessions only a whole window
 * (`transfer_window`). So a block that shares its window is first given a
 * window of its own: a placeholder is made in a new window and the two swap
 * places. The placeholder then holds the block's old place until the move has
 * succeeded, and closing it is the last step; when a step fails, the steps
 * before it are undone in reverse and the arrangement is what it was.
 *
 * One move runs at a time. Two at once on one block would send a placeholder
 * to the destination in the block's stead.
 */

import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile, ensureDataDir } from '../utils/storage';
import { controlSessions } from './control-session';
import { withLayoutGate } from './layout-gate';
import { paneStatusClock } from './pane-status-since';
import { removeLastKnownSession } from './session-metadata';
import { type SessionView, type ViewLayout, type ViewWindow, windowBlocks } from './backend/rex';
import { type BlockMoveResult, type BlockMoveTarget, MOVE_UNDO_MS, type MoveErrorCode, type WindowMoveTarget } from '../../../shared/types';

export const UNDO_MS = MOVE_UNDO_MS;

/**
 * The share of a window given to a block placed along one of its edges, beside
 * everything that is there already.
 */
const EDGE_SHARE = 0.4;

/**
 * Its program ends by itself, so a placeholder left behind by a hrdle that
 * died mid-move closes without anyone looking for it.
 */
const PLACEHOLDER = {
  block: {
    flavor: 'com.superlogical.terminal.shell',
    options: { shell: 'none', command: ['sleep', '30'] },
  },
};

const JOURNAL_FILE = 'block-moves.json';

type Direction = 'horizontal' | 'vertical';
type Side = 'before' | 'after';

export class MoveError extends Error {
  constructor(
    readonly code: MoveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MoveError';
  }
}

/** Beside a block, or beside a split and everything under it. */
interface Beside {
  kind: 'beside';
  anchorId: string;
  anchorIsSplit: boolean;
  direction: Direction;
  side: Side;
  ratio: number;
}

interface OwnWindow {
  kind: 'window';
  beforeWindowId?: string;
  label?: string;
}

type Place = { sessionId: string } & (Beside | OwnWindow);

/** Where a block was, in terms that still mean something once it has left. */
interface Origin {
  sessionId: string;
  windowId: string;
  place: Beside | OwnWindow;
  wasActive: boolean;
  /** The split it sat directly in. */
  parentId?: string;
}

interface MoveRecord {
  id: string;
  blockIds: string[];
  undo: (steps: Steps) => Promise<void>;
  fromSessionId: string;
  toSessionId: string;
  expiresAt: number;
}

interface Traded {
  blockId: string;
  placeholderId: string;
}

interface Journal {
  /** Blocks that traded places with a placeholder, in the order they did. */
  inflight: Traded[];
  /** Sessions a move left without a block, to be closed. */
  emptied: string[];
}

/** How long a screen showing a session that just vanished is sent after its block. */
const FOLLOW_MS = 10_000;

export interface BlockMoveDeps {
  call<T>(method: string, params: Record<string, unknown>): Promise<T>;
  /** The main's session, which nothing leaves and nothing enters. */
  mainSessionId(): Promise<string | undefined>;
  /** The ratio the screens use for the split a block sits in, when one is open. */
  screenRatio(sessionId: string, blockId: string): number | undefined;
  /** A block is now in another session. */
  onRelocated(blockId: string, fromSessionId: string, toSessionId: string): Promise<void>;
  onSessionClosed(sessionId: string): Promise<void>;
  /** The arrangement changed: lists and screens are to be read again. */
  onChanged(): void;
  readJournal(): Promise<Journal | null>;
  writeJournal(journal: Journal): Promise<void>;
  undoMs?: number;
}

/** The steps of one move: how to take each back, and what to clear once it stands. */
class Steps {
  private inverses: Array<() => Promise<unknown>> = [];
  private atEnd: Array<() => Promise<unknown>> = [];

  undoWith(inverse: () => Promise<unknown>): void {
    this.inverses.push(inverse);
  }

  afterwards(step: () => Promise<unknown>): void {
    this.atEnd.push(step);
  }

  /** The move stands from here on: nothing after this can take it back. */
  async commit(): Promise<void> {
    this.inverses = [];
    const steps = this.atEnd;
    this.atEnd = [];
    for (const step of steps) await step().catch(warn('clean up after a move'));
  }

  async rollBack(): Promise<void> {
    for (const inverse of this.inverses.reverse()) await inverse().catch(warn('roll back a move'));
    await this.commit();
  }
}

const warn = (what: string) => (err: unknown) => {
  console.warn(`[block-moves] could not ${what}:`, err instanceof Error ? err.message : err);
};

const tiledLayout = (w: ViewWindow): ViewLayout | undefined =>
  (w.layers?.find((l) => l.kind === 'tiled') ?? w.layers?.[0])?.layout;

const nodeId = (n: ViewLayout | undefined): string | undefined => n?.block_id ?? n?.split?.split_id;

/** The split a block sits directly in, and what is on the other side of it. */
function parentSplit(
  root: ViewLayout | undefined,
  blockId: string,
): { splitId?: string; side: Side; direction: Direction; ratio: number; sibling: ViewLayout } | null {
  const s = root?.split;
  if (!s) return null;
  for (const [own, other, side] of [
    [s.before, s.after, 'before'],
    [s.after, s.before, 'after'],
  ] as Array<[ViewLayout | undefined, ViewLayout | undefined, Side]>) {
    if (own?.block_id === blockId && other) {
      return { splitId: s.split_id, side, direction: s.direction ?? 'horizontal', ratio: s.ratio ?? 0.5, sibling: other };
    }
  }
  return parentSplit(s.before, blockId) ?? parentSplit(s.after, blockId);
}

function holds(root: ViewLayout | undefined, id: string): ViewLayout | null {
  if (!root) return null;
  if (nodeId(root) === id) return root;
  return holds(root.split?.before, id) ?? holds(root.split?.after, id);
}

const EDGES: Record<'left' | 'right' | 'top' | 'bottom', { direction: Direction; side: Side }> = {
  left: { direction: 'horizontal', side: 'before' },
  right: { direction: 'horizontal', side: 'after' },
  top: { direction: 'vertical', side: 'before' },
  bottom: { direction: 'vertical', side: 'after' },
};

export class BlockMoves {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly records: MoveRecord[] = [];
  private readonly emptied = new Set<string>();
  private readonly closed = new Set<string>();
  private readonly trail = new Map<string, { to: string; at: number }>();
  private inflight: Traded[] = [];
  private nextId = 1;

  constructor(private readonly deps: BlockMoveDeps) {}

  moveBlock(sessionId: string, blockId: string, target: BlockMoveTarget): Promise<BlockMoveResult> {
    return this.oneAtATime(async () => {
      const mainId = await this.deps.mainSessionId();
      this.refuseMain(mainId, sessionId, target.sessionId);
      return this.run((steps) =>
        target.side === 'swap' ? this.swapMove(sessionId, blockId, target, steps) : this.placeMove(sessionId, blockId, target, steps),
      );
    });
  }

  moveWindow(sessionId: string, windowId: string, target: WindowMoveTarget): Promise<BlockMoveResult> {
    return this.oneAtATime(async () => {
      const mainId = await this.deps.mainSessionId();
      this.refuseMain(mainId, sessionId, target.sessionId);
      return this.run((steps) => this.windowMove(sessionId, windowId, target, steps));
    });
  }

  undo(moveId: string): Promise<{ sessionId: string }> {
    return this.oneAtATime(async () => {
      const at = this.records.findIndex((r) => r.id === moveId);
      const record = this.records[at];
      if (!record || record.expiresAt <= Date.now()) throw new MoveError('expired', 'this move can no longer be undone');
      const later = this.records.slice(at + 1).some((r) => r.blockIds.some((id) => record.blockIds.includes(id)));
      if (later) throw new MoveError('superseded', 'the block was moved again after this move');
      this.refuseMain(await this.deps.mainSessionId(), record.fromSessionId, record.toSessionId);
      const { fromSessionId, toSessionId } = record;
      await this.run(async (steps) => {
        await record.undo(steps);
        if (toSessionId !== fromSessionId) this.trail.set(toSessionId, { to: fromSessionId, at: Date.now() });
      });
      this.records.splice(at, 1);
      await this.forgetEmptied(fromSessionId);
      // An undo is not undone, so a session it leaves empty has nothing to wait for.
      if (toSessionId !== fromSessionId) await this.closeIfEmpty(toSessionId);
      this.deps.onChanged();
      return { sessionId: fromSessionId };
    });
  }

  /** Whether a session is only waiting to be closed, and so not to be listed. */
  isEmptied(sessionId: string): boolean {
    return this.emptied.has(sessionId);
  }

  /**
   * Whether a session was closed here for being empty. A list being built at
   * that moment writes the sessions it remembers afterwards, this one included,
   * and it would stay in the list as one to resume.
   */
  wasClosed(sessionId: string): boolean {
    return this.closed.has(sessionId);
  }

  /** Where the blocks of a session that just lost its last one went. */
  movedTo(sessionId: string): string | undefined {
    const went = this.trail.get(sessionId);
    return went && (this.emptied.has(sessionId) || Date.now() - went.at < FOLLOW_MS) ? went.to : undefined;
  }

  /**
   * What a hrdle that died mid-move left: the block goes back to the place its
   * placeholder still holds, and a session emptied by a move is closed.
   */
  recover(): Promise<void> {
    return this.oneAtATime(async () => {
      const journal = await this.deps.readJournal();
      if (!journal) return;
      await withLayoutGate(async () => {
        for (const { blockId, placeholderId } of [...journal.inflight].reverse()) {
          const session = (await this.sessions()).find((v) => this.windowOf(v, placeholderId));
          if (!session) continue;
          // Alone in its window is how a block looks that gave its place up; in
          // any other case it is either still at home or where it was going.
          const window = this.windowOf(session, blockId);
          if (window && windowBlocks(window).length === 1) {
            await this.trade(session.session_id, blockId, placeholderId).catch(warn('put a block back'));
          }
          await this.closeBlock(session.session_id, placeholderId).catch(warn('close a placeholder'));
        }
      });
      for (const sessionId of journal.emptied) await this.closeIfEmpty(sessionId);
      await this.deps.writeJournal({ inflight: [], emptied: [] });
      this.deps.onChanged();
    });
  }

  // ---------------------------------------------------------------------------

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run<T>(work: (steps: Steps) => Promise<T>): Promise<T> {
    const steps = new Steps();
    try {
      return await withLayoutGate(async () => {
        try {
          const result = await work(steps);
          await steps.commit();
          return result;
        } catch (err) {
          await steps.rollBack();
          throw err instanceof MoveError ? err : new MoveError('failed', err instanceof Error ? err.message : String(err));
        }
      });
    } finally {
      this.deps.onChanged();
    }
  }

  private refuseMain(mainId: string | undefined, ...sessionIds: Array<string | undefined>): void {
    if (mainId && sessionIds.includes(mainId)) {
      throw new MoveError('main', 'nothing moves out of the main or into it');
    }
  }

  private call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    return this.deps.call<T>(method, params);
  }

  private async sessions(): Promise<SessionView[]> {
    const { sessions = [] } = await this.call<{ sessions?: Array<{ session_id: string }> }>('session.list', {});
    const views = await Promise.all(sessions.map((s) => this.view(s.session_id).catch(() => null)));
    return views.filter((v): v is SessionView => !!v);
  }

  private view(sessionId: string): Promise<SessionView> {
    return this.call<SessionView>('session.view', { session_id: sessionId });
  }

  private async destination(sessionId: string): Promise<SessionView> {
    const view = await this.view(sessionId).catch(() => null);
    if (!view) throw new MoveError('destination_gone', 'the destination session is gone');
    return view;
  }

  private windowOf(view: SessionView, blockId: string): ViewWindow | undefined {
    return view.windows?.find((w) => windowBlocks(w).includes(blockId));
  }

  private originOf(view: SessionView, blockId: string): Origin {
    const windows = view.windows ?? [];
    const w = this.windowOf(view, blockId);
    if (!w) throw new MoveError('block_gone', 'the block is not in this session any more');
    const root = tiledLayout(w);
    const wasActive = view.active_window_id === w.window_id;
    const base = { sessionId: view.session_id, windowId: w.window_id, wasActive };
    if (root?.block_id === blockId) {
      return {
        ...base,
        place: { kind: 'window', beforeWindowId: windows[windows.indexOf(w) + 1]?.window_id, label: w.label },
      };
    }
    const parent = parentSplit(root, blockId);
    const anchorId = nodeId(parent?.sibling);
    if (!parent || !anchorId) throw new MoveError('failed', 'a floating block cannot be moved');
    return {
      ...base,
      parentId: parent.splitId,
      place: {
        kind: 'beside',
        anchorId,
        anchorIsSplit: !parent.sibling.block_id,
        direction: parent.direction,
        side: parent.side,
        ratio: this.deps.screenRatio(view.session_id, blockId) ?? parent.ratio,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // The moves
  // ---------------------------------------------------------------------------

  private async placeMove(sessionId: string, blockId: string, target: BlockMoveTarget, steps: Steps): Promise<BlockMoveResult> {
    const from = await this.sourceView(sessionId);
    const origin = this.originOf(from, blockId);
    const created = target.newSession ? await this.createSession(target.newSession.name, from, origin.place.kind === 'window', steps) : undefined;
    const to = created ?? (target.sessionId && target.sessionId !== sessionId ? await this.destination(target.sessionId) : from);
    const place = { sessionId: to.session_id, ...this.placeFor(to, blockId, target) };
    if (this.isThere(origin, place)) throw new MoveError('same_place', 'the block is there already');

    const windowId = await this.relocate(blockId, from, origin, place, steps);
    await steps.commit();
    await this.settleFocus(from, to, blockId, windowId);
    return this.record([blockId], from.session_id, to.session_id, windowId, (undoing) => this.putBack(blockId, origin, undoing));
  }

  private async swapMove(sessionId: string, blockId: string, target: BlockMoveTarget, steps: Steps): Promise<BlockMoveResult> {
    const otherId = target.blockId;
    if (!otherId || otherId === blockId) throw new MoveError('same_place', 'a block swaps with another one');
    const from = await this.sourceView(sessionId);
    if (!this.windowOf(from, blockId)) throw new MoveError('block_gone', 'the block is not in this session any more');
    const to = target.sessionId && target.sessionId !== sessionId ? await this.destination(target.sessionId) : from;
    const window = this.windowOf(to, otherId);
    if (!window) throw new MoveError('destination_gone', 'the block to swap with is gone');
    await this.swap(blockId, from, otherId, to, steps);
    await steps.commit();
    await this.settleFocus(from, to, blockId, window.window_id);
    return this.record([blockId, otherId], from.session_id, to.session_id, window.window_id, async (undoing) => {
      const a = await this.find(blockId);
      const b = await this.find(otherId);
      const same = a.session_id === b.session_id;
      await this.swap(blockId, a, otherId, same ? a : b, undoing);
      await undoing.commit();
      await this.settleFocus(a, same ? a : b, blockId, this.windowOf(b, otherId)?.window_id ?? '');
    });
  }

  private async windowMove(sessionId: string, windowId: string, target: WindowMoveTarget, steps: Steps): Promise<BlockMoveResult> {
    const from = await this.sourceView(sessionId);
    const windows = from.windows ?? [];
    const at = windows.findIndex((w) => w.window_id === windowId);
    if (at < 0) throw new MoveError('block_gone', 'the window is not in this session any more');
    const next = windows[at + 1]?.window_id;
    const blockIds = windowBlocks(windows[at]);
    const wasActive = from.active_window_id === windowId;
    const created = target.newSession ? await this.createSession(target.newSession.name, from, true, steps) : undefined;
    const to = created ?? (target.sessionId && target.sessionId !== sessionId ? await this.destination(target.sessionId) : from);
    const before = target.beforeWindowId ?? undefined;
    if (before && !to.windows?.some((w) => w.window_id === before)) {
      throw new MoveError('destination_gone', 'the window to place it before is gone');
    }
    if (to === from && (before === windowId || before === next)) throw new MoveError('same_place', 'the window is there already');
    await this.sendWindow(windowId, blockIds, from.session_id, to.session_id, before, next, steps);
    await steps.commit();
    if (to !== from) await this.settleFocus(from, to, blockIds[0], windowId);
    return this.record(blockIds, from.session_id, to.session_id, windowId, async (undoing) => {
      const now = await this.find(blockIds[0]);
      const home = await this.destination(sessionId);
      const anchor = home.windows?.some((w) => w.window_id === next) ? next : undefined;
      await this.sendWindow(windowId, blockIds, now.session_id, sessionId, anchor, undefined, undoing);
      await undoing.commit();
      if (wasActive) await this.focusWindow(sessionId, windowId);
    });
  }

  private async sourceView(sessionId: string): Promise<SessionView> {
    const view = await this.view(sessionId).catch(() => null);
    if (!view) throw new MoveError('block_gone', 'the session is gone');
    return view;
  }

  /** The session a block is in now, which an undo has to look up. */
  private async find(blockId: string): Promise<SessionView> {
    const view = (await this.sessions()).find((s) => this.windowOf(s, blockId));
    if (!view) throw new MoveError('block_gone', 'the block was closed');
    return view;
  }

  private async createSession(name: string, from: SessionView, wholeWindow: boolean, steps: Steps): Promise<SessionView> {
    if (wholeWindow && from.windows?.length === 1) {
      throw new MoveError('same_place', 'it is alone in its session already');
    }
    const { session_id } = await this.call<{ session_id: string }>('session.create', { label: name });
    steps.undoWith(() => this.call('session.destroy', { session_id }));
    return { session_id, label: name, windows: [] };
  }

  private placeFor(to: SessionView, blockId: string, target: BlockMoveTarget): Beside | OwnWindow {
    const gone = () => new MoveError('destination_gone', 'the place to move to is gone');
    if (target.blockId) {
      const w = this.windowOf(to, target.blockId);
      if (!w || !holds(tiledLayout(w), target.blockId)) throw gone();
      if (target.blockId === blockId) throw new MoveError('same_place', 'the block is there already');
      const edge = EDGES[(target.side ?? 'right') as keyof typeof EDGES];
      return { kind: 'beside', anchorId: target.blockId, anchorIsSplit: false, ratio: 0.5, ...edge };
    }
    if (target.windowId) {
      const root = tiledLayout(to.windows?.find((w) => w.window_id === target.windowId) ?? { window_id: '' });
      const anchorId = nodeId(root);
      if (!anchorId) throw gone();
      if (anchorId === blockId) throw new MoveError('same_place', 'the block is there already');
      const edge = EDGES[(target.side ?? 'right') as keyof typeof EDGES];
      const share = root?.block_id ? 0.5 : EDGE_SHARE;
      return {
        kind: 'beside',
        anchorId,
        anchorIsSplit: !root?.block_id,
        ratio: edge.side === 'before' ? share : 1 - share,
        ...edge,
      };
    }
    const before = target.beforeWindowId ?? undefined;
    if (before && !to.windows?.some((w) => w.window_id === before)) throw gone();
    return { kind: 'window', beforeWindowId: before };
  }

  private isThere(origin: Origin, place: Place): boolean {
    if (origin.sessionId !== place.sessionId || origin.place.kind !== place.kind) return false;
    if (place.kind === 'window') {
      const own = origin.place as OwnWindow;
      return place.beforeWindowId === origin.windowId || place.beforeWindowId === own.beforeWindowId;
    }
    const own = origin.place as Beside;
    const anchored = own.anchorId === place.anchorId || origin.parentId === place.anchorId;
    return anchored && own.direction === place.direction && own.side === place.side;
  }

  // ---------------------------------------------------------------------------
  // The steps
  // ---------------------------------------------------------------------------

  /** Put a block in a place; answers the window it ends in. */
  private async relocate(blockId: string, from: SessionView, origin: Origin, place: Place, steps: Steps): Promise<string> {
    const alone = origin.place.kind === 'window';
    const leaves = place.sessionId !== from.session_id;
    if (!leaves && place.kind === 'beside') return this.putBeside(place.sessionId, blockId, place, steps);

    const windowId = alone ? origin.windowId : (await this.ownWindow(from.session_id, blockId, steps)).windowId;
    const before = place.kind === 'window' ? place.beforeWindowId : undefined;
    const next = alone ? (origin.place as OwnWindow).beforeWindowId : undefined;
    if (leaves || before || alone) {
      await this.sendWindow(windowId, [blockId], from.session_id, place.sessionId, before, next, steps);
    }
    if (place.kind === 'beside') return this.putBeside(place.sessionId, blockId, place, steps);
    return windowId;
  }

  /** Beside an anchor of the session the block is already in. */
  private async putBeside(sessionId: string, blockId: string, place: Beside, steps: Steps): Promise<string> {
    const { anchorId, direction, side, ratio } = place;
    if (place.anchorIsSplit) {
      // `move_block` only goes beside a block, so a placeholder is split off first.
      const made = await this.call<{ block_ids?: string[] }>('session.new_split', {
        session_id: sessionId,
        anchor_id: anchorId,
        direction,
        side,
        ratio,
        layout: PLACEHOLDER,
        focus: false,
      });
      await this.tradeWithPlaceholder(sessionId, blockId, made.block_ids?.[0], steps);
    } else {
      await this.call('session.move_block', { session_id: sessionId, block_id: blockId, anchor_block_id: anchorId, direction, side, ratio });
    }
    const w = this.windowOf(await this.view(sessionId), blockId);
    return w?.window_id ?? '';
  }

  /** Give a block a window of its own, its old place held by a placeholder. */
  private async ownWindow(sessionId: string, blockId: string, steps: Steps): Promise<{ windowId: string; placeholderId: string }> {
    const made = await this.call<{ window_id: string; block_ids?: string[] }>('session.new_window', {
      session_id: sessionId,
      layout: PLACEHOLDER,
      focus: false,
    });
    const placeholderId = await this.tradeWithPlaceholder(sessionId, blockId, made.block_ids?.[0], steps);
    return { windowId: made.window_id, placeholderId };
  }

  private async tradeWithPlaceholder(sessionId: string, blockId: string, placeholderId: string | undefined, steps: Steps): Promise<string> {
    if (!placeholderId) throw new Error('Rex made no placeholder block');
    steps.afterwards(async () => {
      await this.closeBlock(sessionId, placeholderId);
      this.inflight = this.inflight.filter((t) => t.placeholderId !== placeholderId);
      await this.saveJournal();
    });
    this.inflight.push({ blockId, placeholderId });
    await this.saveJournal();
    await this.trade(sessionId, blockId, placeholderId);
    steps.undoWith(() => this.trade(sessionId, blockId, placeholderId));
    return placeholderId;
  }

  private trade(session_id: string, block_id: string, other_block_id: string): Promise<unknown> {
    return this.call('session.swap_blocks', { session_id, block_id, other_block_id });
  }

  private async sendWindow(
    windowId: string,
    blockIds: string[],
    fromId: string,
    toId: string,
    before: string | undefined,
    backBefore: string | undefined,
    steps: Steps,
  ): Promise<void> {
    const go = async (a: string, b: string, beforeId?: string) => {
      const anchor = beforeId ? { before_window_id: beforeId } : {};
      if (a === b) await this.call('session.move_window', { session_id: a, window_id: windowId, ...anchor });
      else await this.call('session.transfer_window', { session_id: a, window_id: windowId, to_session_id: b, focus: false, ...anchor });
      if (a !== b) for (const id of blockIds) await this.deps.onRelocated(id, a, b);
    };
    await go(fromId, toId, before);
    steps.undoWith(() => go(toId, fromId, backBefore));
  }

  private async swap(blockId: string, from: SessionView, otherId: string, to: SessionView, steps: Steps): Promise<void> {
    const { session_id: home } = from;
    const { session_id: away } = to;
    if (home === away) {
      await this.trade(home, blockId, otherId);
      steps.undoWith(() => this.trade(home, blockId, otherId));
      return;
    }
    // The block visits the other session in a window of its own, trades places
    // there, and the window goes home with the other block in it.
    const origin = this.originOf(from, blockId);
    const next = origin.place.kind === 'window' ? origin.place.beforeWindowId : undefined;
    const own = origin.place.kind === 'window' ? undefined : await this.ownWindow(home, blockId, steps);
    const windowId = own?.windowId ?? origin.windowId;
    await this.sendWindow(windowId, [blockId], home, away, undefined, next, steps);
    await this.trade(away, blockId, otherId);
    steps.undoWith(() => this.trade(away, blockId, otherId));
    await this.sendWindow(windowId, [otherId], away, home, next, undefined, steps);
    if (!own) return;
    // The placeholder still holds the block's old place, now for the other one.
    await this.trade(home, otherId, own.placeholderId);
    steps.undoWith(() => this.trade(home, otherId, own.placeholderId));
  }

  /** Return a block to where it was, or as near as what is left allows. */
  private async putBack(blockId: string, origin: Origin, steps: Steps): Promise<void> {
    const now = await this.find(blockId);
    const home = now.session_id === origin.sessionId ? now : await this.view(origin.sessionId).catch(() => null);
    if (!home) throw new MoveError('destination_gone', 'the session it came from was closed');
    const place = origin.place;
    let back: Place;
    if (place.kind === 'window') {
      const next = home.windows?.some((w) => w.window_id === place.beforeWindowId) ? place.beforeWindowId : undefined;
      back = { sessionId: home.session_id, kind: 'window', beforeWindowId: next };
    } else {
      const w = home.windows?.find((x) => holds(tiledLayout(x), place.anchorId));
      const window = home.windows?.find((x) => x.window_id === origin.windowId);
      // The neighbour is gone or went elsewhere: the window it was in, else a new one.
      back = {
        sessionId: home.session_id,
        ...(w ? place : window ? this.placeFor(home, blockId, { windowId: window.window_id }) : { kind: 'window' as const }),
      };
    }
    const windowId = await this.relocate(blockId, now, this.originOf(now, blockId), back, steps);
    await steps.commit();
    const label = place.kind === 'window' ? place.label : undefined;
    if (label && windowId !== origin.windowId && !/^Window [0-9a-f]{8}$/.test(label)) {
      await this.call('session.set_window_label', { session_id: home.session_id, window_id: windowId, label }).catch(warn('name a window'));
    }
    await this.settleFocus(now, home, blockId, windowId);
    if (origin.wasActive) await this.focusBlock(home.session_id, blockId);
  }

  /**
   * Keep every session on the window it was showing. The one exception is a
   * session whose shown window went away with the block: if the block is still
   * in that session, it is followed.
   */
  private async settleFocus(from: SessionView, to: SessionView, blockId: string, windowId: string): Promise<void> {
    for (const was of from === to ? [from] : [from, to]) {
      const now = await this.view(was.session_id).catch(() => null);
      if (!now || !was.active_window_id) continue;
      const shown = now.windows?.some((w) => w.window_id === was.active_window_id);
      if (was.session_id === to.session_id && (windowId === was.active_window_id || !shown)) {
        await this.focusBlock(to.session_id, blockId);
      } else if (shown && now.active_window_id !== was.active_window_id) {
        await this.focusWindow(was.session_id, was.active_window_id);
      }
    }
  }

  private async focusWindow(session_id: string, window_id: string): Promise<void> {
    await this.call('session.focus_window', { session_id, window_id }).catch(warn('show a window'));
  }

  private async focusBlock(session_id: string, block_id: string): Promise<void> {
    await this.call('session.focus_block', { session_id, block_id }).catch(warn('focus a block'));
  }

  private async closeBlock(session_id: string, block_id: string): Promise<void> {
    await this.call('block.close', { session_id, block_id });
  }

  // ---------------------------------------------------------------------------
  // Undo, and the sessions left empty
  // ---------------------------------------------------------------------------

  private async record(
    blockIds: string[],
    fromSessionId: string,
    toSessionId: string,
    windowId: string,
    undo: (steps: Steps) => Promise<void>,
  ): Promise<BlockMoveResult> {
    const undoMs = this.deps.undoMs ?? UNDO_MS;
    const left = fromSessionId === toSessionId ? null : await this.view(fromSessionId).catch(() => null);
    const emptied = !!left && (left.windows?.length ?? 0) === 0;
    const record: MoveRecord = {
      id: `move-${Date.now().toString(36)}-${this.nextId++}`,
      blockIds,
      undo,
      fromSessionId,
      toSessionId,
      expiresAt: Date.now() + undoMs,
    };
    this.records.push(record);
    setTimeout(() => void this.expire(record), undoMs).unref?.();
    if (emptied) {
      this.trail.set(fromSessionId, { to: toSessionId, at: Date.now() });
      this.emptied.add(fromSessionId);
      await this.saveJournal();
    }
    const shown = (await this.view(toSessionId).catch(() => null))?.active_window_id === windowId;
    return { moveId: record.id, undoMs, sessionId: toSessionId, windowId, blockIds, shown, emptied };
  }

  private expire(record: MoveRecord): Promise<void> {
    return this.oneAtATime(async () => {
      const at = this.records.indexOf(record);
      if (at < 0) return;
      this.records.splice(at, 1);
      if (!this.emptied.has(record.fromSessionId)) return;
      await this.closeIfEmpty(record.fromSessionId);
      await this.forgetEmptied(record.fromSessionId);
      this.deps.onChanged();
    });
  }

  private async forgetEmptied(sessionId: string): Promise<void> {
    if (!this.emptied.delete(sessionId)) return;
    await this.saveJournal();
  }

  /** Something may have been opened in it since, here or in Rex. */
  private async closeIfEmpty(sessionId: string): Promise<void> {
    const view = await this.view(sessionId).catch(() => null);
    if (!view || (view.windows?.length ?? 0) > 0) return;
    this.closed.add(sessionId);
    await this.call('session.destroy', { session_id: sessionId }).catch(warn('close an emptied session'));
    await this.deps.onSessionClosed(sessionId).catch(warn('forget a closed session'));
  }

  private async saveJournal(): Promise<void> {
    await this.deps.writeJournal({ inflight: this.inflight, emptied: [...this.emptied] }).catch(warn('write the move journal'));
  }
}

async function journalPath(): Promise<string> {
  return join(await ensureDataDir(), JOURNAL_FILE);
}

export const journalStore: Pick<BlockMoveDeps, 'readJournal' | 'writeJournal'> = {
  async readJournal() {
    try {
      const data = JSON.parse(await readFile(await journalPath(), 'utf-8')) as Partial<Journal>;
      return { inflight: data.inflight ?? [], emptied: data.emptied ?? [] };
    } catch {
      return null;
    }
  },
  async writeJournal(journal) {
    const path = await journalPath();
    if (journal.inflight.length === 0 && journal.emptied.length === 0) await unlink(path).catch(() => undefined);
    else await atomicWriteFile(path, JSON.stringify(journal));
  },
};

let afterMove: () => void = () => {};

/** The sessions push registers itself here: it is built on the session list,
 *  which imports this module. */
export function setAfterMove(listener: () => void): void {
  afterMove = listener;
}

// Imported when called: the session list asks this module which sessions to
// leave out, and everything below sits on top of the session list.
export const blockMoves = new BlockMoves({
  ...journalStore,
  call: async (method, params) => (await import('./rex/rex-client')).rexClient.call(method, params),
  async mainSessionId() {
    const { backend } = await import('./backend');
    const { mainWorkspaceIdIn } = await import('./main-workspace');
    return mainWorkspaceIdIn(await backend.listSessions());
  },
  screenRatio: (sessionId, blockId) => controlSessions.get(sessionId)?.splitRatioAround(blockId),
  async onRelocated(blockId, fromSessionId, toSessionId) {
    const { backend } = await import('./backend');
    paneStatusClock.move(backend.paneRefIn(fromSessionId, blockId), backend.paneRefIn(toSessionId, blockId));
    // A session keeps the last agent it was seen with, to resume it when lost;
    // an agent that moved out is not this session's to resume.
    await removeLastKnownSession(fromSessionId).catch(warn('forget a session as it was'));
  },
  onSessionClosed: removeLastKnownSession,
  onChanged() {
    void import('./backend').then(({ backend }) => {
      backend.invalidate();
      afterMove();
    });
  },
});
