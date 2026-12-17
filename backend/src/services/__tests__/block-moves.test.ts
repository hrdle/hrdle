import { beforeEach, describe, expect, test } from 'bun:test';
import type { SessionView, ViewLayout, ViewWindow } from '../backend/rex';
import { type BlockMoveDeps, BlockMoves, MoveError } from '../block-moves';

/**
 * As much of Rex as a move touches, with its rules: a block moves and swaps
 * only within its session, a window alone crosses sessions, and a split left
 * with one side collapses onto it.
 */
class FakeRex {
  sessions: SessionView[] = [];
  calls: string[] = [];
  failOn: string | null = null;
  private ids = 0;

  id(kind: string): string {
    return `${kind}${++this.ids}`;
  }

  add(session_id: string, ...layouts: ViewLayout[]): void {
    const windows = layouts.map((l) => this.window(l));
    this.sessions.push({ session_id, label: session_id, windows, active_window_id: windows[0]?.window_id });
  }

  private window(layout: ViewLayout): ViewWindow {
    return { window_id: this.id('w'), label: '', layers: [{ kind: 'tiled', layout }] };
  }

  private session(id: unknown): SessionView {
    const s = this.sessions.find((x) => x.session_id === id);
    if (!s) throw new Error(`session_not_found ${id}`);
    return s;
  }

  private root(w: ViewWindow): ViewLayout {
    return w.layers?.[0].layout as ViewLayout;
  }

  private setRoot(w: ViewWindow, layout: ViewLayout): void {
    w.layers = [{ kind: 'tiled', layout }];
  }

  private map(n: ViewLayout, f: (n: ViewLayout) => ViewLayout | null): ViewLayout | null {
    const here = f(n);
    if (here !== n) return here;
    if (!n.split) return n;
    const before = this.map(n.split.before as ViewLayout, f);
    const after = this.map(n.split.after as ViewLayout, f);
    if (!before || !after) return before ?? after;
    return { split: { ...n.split, before, after } };
  }

  private edit(s: SessionView, f: (n: ViewLayout) => ViewLayout | null): void {
    const gone: ViewWindow[] = [];
    for (const w of s.windows ?? []) {
      const next = this.map(this.root(w), f);
      if (next) this.setRoot(w, next);
      else gone.push(w);
    }
    for (const w of gone) this.dropWindow(s, w);
  }

  private dropWindow(s: SessionView, w: ViewWindow): void {
    s.windows = (s.windows ?? []).filter((x) => x !== w);
    if (s.active_window_id === w.window_id) s.active_window_id = s.windows[0]?.window_id;
  }

  private insert(s: SessionView, w: ViewWindow, before: unknown): void {
    const list = s.windows ?? [];
    const at = list.findIndex((x) => x.window_id === before);
    s.windows = at < 0 ? [...list, w] : [...list.slice(0, at), w, ...list.slice(at)];
    s.active_window_id ??= w.window_id;
  }

  private beside(s: SessionView, anchor: unknown, p: Record<string, unknown>, node: ViewLayout): void {
    const split_id = this.id('s');
    let placed = false;
    this.edit(s, (n) => {
      if (placed || (n.block_id !== anchor && n.split?.split_id !== anchor)) return n;
      placed = true;
      const [before, after] = p.side === 'before' ? [node, n] : [n, node];
      return { split: { split_id, direction: p.direction as 'horizontal', ratio: p.ratio as number, before, after } };
    });
    if (!placed) throw new Error('not_found');
  }

  call = async <T>(method: string, p: Record<string, unknown>): Promise<T> => {
    await Promise.resolve();
    const name = method.replace('session.', '');
    if (name !== 'view' && name !== 'list') this.calls.push(name);
    if (name === this.failOn) throw new Error(`${name} refused`);
    return this.handle(name, p) as T;
  };

  private handle(name: string, p: Record<string, unknown>): unknown {
    if (name === 'list') return { sessions: this.sessions };
    if (name === 'create') {
      const session_id = this.id('session');
      this.sessions.push({ session_id, label: p.label as string, windows: [] });
      return { session_id };
    }
    const s = this.session(p.session_id);
    switch (name) {
      case 'view':
        return structuredClone(s);
      case 'destroy':
        this.sessions = this.sessions.filter((x) => x !== s);
        return {};
      case 'new_window': {
        const block_id = this.id('placeholder');
        const w = this.window({ block_id });
        this.insert(s, w, undefined);
        return { window_id: w.window_id, block_ids: [block_id] };
      }
      case 'new_split': {
        const block_id = this.id('placeholder');
        this.beside(s, p.anchor_id, p, { block_id });
        return { block_ids: [block_id] };
      }
      case 'swap_blocks': {
        const [a, b] = [p.block_id as string, p.other_block_id as string];
        const all = JSON.stringify(s.windows);
        if (!all.includes(`"${a}"`) || !all.includes(`"${b}"`)) throw new Error('not_found');
        const other = new Map([
          [a, b],
          [b, a],
        ]);
        this.edit(s, (n) => (n.block_id && other.has(n.block_id) ? { block_id: other.get(n.block_id) } : n));
        return {};
      }
      case 'move_block': {
        if (!JSON.stringify(s.windows).includes(`"${p.anchor_block_id}"`)) throw new Error('not_found');
        this.edit(s, (n) => (n.block_id === p.block_id ? null : n));
        this.beside(s, p.anchor_block_id, p, { block_id: p.block_id as string });
        return {};
      }
      case 'block.close':
        this.edit(s, (n) => (n.block_id === p.block_id ? null : n));
        return {};
      case 'move_window':
      case 'transfer_window': {
        const w = s.windows?.find((x) => x.window_id === p.window_id);
        if (!w) throw new Error('not_found');
        const to = name === 'move_window' ? s : this.session(p.to_session_id);
        const active = s.active_window_id;
        this.dropWindow(s, w);
        this.insert(to, w, p.before_window_id);
        if (to === s) s.active_window_id = active;
        return {};
      }
      case 'focus_window':
        s.active_window_id = p.window_id as string;
        return {};
      case 'focus_block':
        s.active_window_id = s.windows?.find((w) => JSON.stringify(w.layers).includes(`"${p.block_id}"`))?.window_id;
        return {};
      default:
        return {};
    }
  }

  /** `a | b` side by side, `a / b` stacked, with the ratio when it is not a half. */
  draw(sessionId: string): string[] {
    const show = (n: ViewLayout): string => {
      if (!n.split) return n.block_id ?? '';
      const at = n.split.ratio === 0.5 ? '' : `${n.split.ratio}`;
      return `(${show(n.split.before as ViewLayout)} ${n.split.direction === 'vertical' ? '/' : '|'}${at} ${show(n.split.after as ViewLayout)})`;
    };
    return (this.sessions.find((s) => s.session_id === sessionId)?.windows ?? []).map((w) => show(this.root(w)));
  }
}

const block = (block_id: string): ViewLayout => ({ block_id });
let split = 0;
const beside = (a: ViewLayout, b: ViewLayout, ratio = 0.5, direction: 'horizontal' | 'vertical' = 'horizontal'): ViewLayout => ({
  split: { split_id: `split-${++split}`, direction, ratio, before: a, after: b },
});

let rex: FakeRex;
let journal: { inflight: Array<{ blockId: string; placeholderId: string }>; emptied: string[] } | null;
let closed: string[];
let mainId: string | undefined;

function makeMoves(extra: Partial<BlockMoveDeps> = {}): BlockMoves {
  return new BlockMoves({
    call: rex.call,
    mainSessionId: async () => mainId,
    screenRatio: () => undefined,
    onRelocated: async () => {},
    onSessionClosed: async (id) => void closed.push(id),
    onChanged: () => {},
    readJournal: async () => journal,
    writeJournal: async (j) => {
      journal = structuredClone(j);
    },
    ...extra,
  });
}

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'moved',
    (e) => (e instanceof MoveError ? e.code : String(e)),
  );

let moves: BlockMoves;
beforeEach(() => {
  rex = new FakeRex();
  rex.add('one', beside(block('a'), beside(block('b'), block('c'), 0.3, 'vertical'), 0.4), block('d'));
  rex.add('two', block('x'));
  rex.add('three', beside(block('p'), block('q')));
  journal = null;
  closed = [];
  mainId = undefined;
  moves = makeMoves();
});

describe('BlockMoves within a session', () => {
  test('puts a block beside another, and back with the ratio its split had', async () => {
    const before = rex.draw('one');
    const moved = await moves.moveBlock('one', 'b', { blockId: 'd', side: 'left' });
    expect(rex.draw('one')).toEqual(['(a |0.4 c)', '(b | d)']);
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(before);
  });

  test('swaps two blocks across windows', async () => {
    const moved = await moves.moveBlock('one', 'a', { blockId: 'd', side: 'swap' });
    expect(rex.draw('one')).toEqual(['(d |0.4 (b /0.3 c))', 'a']);
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.3 c))', 'd']);
  });

  test('puts a block along an edge of its whole window', async () => {
    const windowId = rex.sessions[0].windows?.[0].window_id;
    await moves.moveBlock('one', 'a', { windowId, side: 'bottom' });
    expect(rex.draw('one')).toEqual(['((b /0.3 c) /0.6 a)', 'd']);
  });

  test('gives a block a window of its own and leaves no placeholder', async () => {
    await moves.moveBlock('one', 'c', {});
    expect(rex.draw('one')).toEqual(['(a |0.4 b)', 'd', 'c']);
    expect(journal).toEqual({ inflight: [], emptied: [] });
  });

  test('keeps the window on screen, or follows the block when that window went', async () => {
    const [first, second] = rex.sessions[0].windows ?? [];
    await moves.moveBlock('one', 'c', {});
    expect(rex.sessions[0].active_window_id).toBe(first.window_id);
    rex.sessions[0].active_window_id = second.window_id;
    await moves.moveBlock('one', 'd', { blockId: 'a', side: 'top' });
    expect(rex.sessions[0].active_window_id).toBe(first.window_id);
  });

  test('uses the ratio on screen rather than the one Rex has', async () => {
    moves = makeMoves({ screenRatio: (_, id) => (id === 'b' ? 0.8 : undefined) });
    const moved = await moves.moveBlock('one', 'b', { blockId: 'd', side: 'left' });
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.8 c))', 'd']);
  });

  test('refuses the place a block is in', async () => {
    expect(await codeOf(moves.moveBlock('one', 'b', { blockId: 'c', side: 'top' }))).toBe('same_place');
    expect(await codeOf(moves.moveBlock('one', 'b', { blockId: 'b', side: 'top' }))).toBe('same_place');
    expect(await codeOf(moves.moveBlock('two', 'x', {}))).toBe('same_place');
    const windowId = rex.sessions[0].windows?.[0].window_id;
    expect(await codeOf(moves.moveBlock('one', 'a', { windowId, side: 'left' }))).toBe('same_place');
  });
});

describe('BlockMoves between sessions', () => {
  test('moves a block beside one in another session, and back', async () => {
    const moved = await moves.moveBlock('one', 'b', { sessionId: 'three', blockId: 'q', side: 'bottom' });
    expect(moved).toMatchObject({ sessionId: 'three', emptied: false });
    expect(rex.draw('one')).toEqual(['(a |0.4 c)', 'd']);
    expect(rex.draw('three')).toEqual(['(p | (q / b))']);
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.3 c))', 'd']);
    expect(rex.draw('three')).toEqual(['(p | q)']);
  });

  test('swaps blocks of two sessions', async () => {
    const moved = await moves.moveBlock('one', 'b', { sessionId: 'three', blockId: 'q', side: 'swap' });
    expect(rex.draw('one')).toEqual(['(a |0.4 (q /0.3 c))', 'd']);
    expect(rex.draw('three')).toEqual(['(p | b)']);
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.3 c))', 'd']);
    expect(rex.draw('three')).toEqual(['(p | q)']);
  });

  test('moves a block to a new session, which its undo takes away again', async () => {
    const moved = await moves.moveBlock('one', 'b', { newSession: { name: 'fresh' } });
    expect(rex.draw(moved.sessionId)).toEqual(['b']);
    await moves.undo(moved.moveId);
    expect(rex.sessions.map((s) => s.session_id)).toEqual(['one', 'two', 'three']);
    expect(closed).toEqual([moved.sessionId]);
    expect(moves.wasClosed(moved.sessionId)).toBe(true);
    expect(moves.wasClosed('one')).toBe(false);
  });

  test('an undo leaves the session it takes the block from on the window it shows', async () => {
    const shown = rex.sessions[0].active_window_id;
    const moved = await moves.moveBlock('two', 'x', { sessionId: 'one' });
    expect(rex.sessions[0].active_window_id).toBe(shown);
    await moves.undo(moved.moveId);
    expect(rex.sessions[0].active_window_id).toBe(shown);
    expect(rex.draw('two')).toEqual(['x']);
  });

  test('moves a window and puts it back in its order', async () => {
    const first = rex.sessions[0].windows?.[0].window_id ?? '';
    const moved = await moves.moveWindow('one', first, { sessionId: 'two' });
    expect(rex.draw('two')).toEqual(['x', '(a |0.4 (b /0.3 c))']);
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.3 c))', 'd']);
    expect(rex.sessions[0].active_window_id).toBe(first);
  });

  test('an emptied session stays for the undo and is closed after it', async () => {
    moves = makeMoves({ undoMs: 20 });
    const moved = await moves.moveBlock('two', 'x', { sessionId: 'three' });
    expect(moved.emptied).toBe(true);
    expect(moves.isEmptied('two')).toBe(true);
    expect(moves.movedTo('two')).toBe('three');
    expect(journal?.emptied).toEqual(['two']);
    await Bun.sleep(60);
    expect(rex.sessions.map((s) => s.session_id)).toEqual(['one', 'three']);
    expect(closed).toEqual(['two']);
    expect(moves.isEmptied('two')).toBe(false);
    expect(await codeOf(moves.undo(moved.moveId))).toBe('expired');
  });

  test('undoing the move that emptied a session brings it back', async () => {
    const moved = await moves.moveBlock('two', 'x', { sessionId: 'three' });
    await moves.undo(moved.moveId);
    expect(rex.draw('two')).toEqual(['x']);
    expect(moves.isEmptied('two')).toBe(false);
    expect(journal).toEqual({ inflight: [], emptied: [] });
  });

  test('an emptied session somebody opened a window in is not closed', async () => {
    moves = makeMoves({ undoMs: 20 });
    await moves.moveBlock('two', 'x', { sessionId: 'three' });
    await rex.call('session.new_window', { session_id: 'two' });
    await Bun.sleep(60);
    expect(rex.sessions.some((s) => s.session_id === 'two')).toBe(true);
  });
});

describe('BlockMoves refusals and failures', () => {
  test('nothing leaves the main and nothing enters it', async () => {
    mainId = 'two';
    expect(await codeOf(moves.moveBlock('two', 'x', { sessionId: 'one' }))).toBe('main');
    expect(await codeOf(moves.moveBlock('one', 'b', { sessionId: 'two' }))).toBe('main');
    expect(await codeOf(moves.moveWindow('two', 'w3', { sessionId: 'one' }))).toBe('main');
    expect(rex.calls).toEqual([]);
  });

  test('says what is gone', async () => {
    expect(await codeOf(moves.moveBlock('one', 'zz', {}))).toBe('block_gone');
    expect(await codeOf(moves.moveBlock('nowhere', 'a', {}))).toBe('block_gone');
    expect(await codeOf(moves.moveBlock('one', 'a', { sessionId: 'nowhere' }))).toBe('destination_gone');
    expect(await codeOf(moves.moveBlock('one', 'a', { sessionId: 'three', blockId: 'zz', side: 'left' }))).toBe('destination_gone');
  });

  for (const failing of ['transfer_window', 'move_block', 'new_split', 'swap_blocks', 'new_window']) {
    test(`a refused ${failing} leaves everything as it was`, async () => {
      const before = rex.sessions.map((s) => rex.draw(s.session_id));
      const windowId = rex.sessions[2].windows?.[0].window_id;
      const target = failing === 'new_split' ? { sessionId: 'three', windowId, side: 'top' as const } : { sessionId: 'three', blockId: 'q', side: 'top' as const };
      rex.failOn = failing;
      expect(await codeOf(moves.moveBlock('one', 'b', target))).toBe('failed');
      rex.failOn = null;
      expect(rex.sessions.map((s) => rex.draw(s.session_id))).toEqual(before);
    });
  }

  test('a new session is not left behind by a move that failed', async () => {
    rex.failOn = 'transfer_window';
    expect(await codeOf(moves.moveBlock('one', 'b', { newSession: { name: 'fresh' } }))).toBe('failed');
    expect(rex.sessions.map((s) => s.session_id)).toEqual(['one', 'two', 'three']);
  });

  test('two moves of one block at once run one after the other', async () => {
    const results = await Promise.all([
      codeOf(moves.moveBlock('one', 'b', { sessionId: 'two' })),
      codeOf(moves.moveBlock('one', 'b', { sessionId: 'three' })),
    ]);
    expect(results).toEqual(['moved', 'block_gone']);
    expect(rex.draw('two')).toEqual(['x', 'b']);
    expect(rex.draw('three')).toEqual(['(p | q)']);
  });

  test('a move is not undone under a later one of the same block', async () => {
    const first = await moves.moveBlock('one', 'b', { sessionId: 'two' });
    const second = await moves.moveBlock('two', 'b', { sessionId: 'three' });
    expect(await codeOf(moves.undo(first.moveId))).toBe('superseded');
    await moves.undo(second.moveId);
    await moves.undo(first.moveId);
    expect(rex.draw('one')).toEqual(['(a |0.4 (b /0.3 c))', 'd']);
  });

  test('a block whose neighbour is gone returns to the window it was in', async () => {
    const moved = await moves.moveBlock('one', 'c', { sessionId: 'two' });
    await rex.call('session.block.close', { session_id: 'one', block_id: 'b' });
    await moves.undo(moved.moveId);
    expect(rex.draw('one')).toEqual(['(a | c)', 'd']);
  });
});

describe('BlockMoves recovery', () => {
  test('puts back a block whose place a placeholder still holds', async () => {
    rex.add('cut-short', beside(block('ph'), block('k'), 0.7), block('m'));
    journal = { inflight: [{ blockId: 'm', placeholderId: 'ph' }], emptied: [] };
    await moves.recover();
    expect(rex.draw('cut-short')).toEqual(['(m |0.7 k)']);
  });

  test('leaves a block that had not given its place up yet', async () => {
    rex.add('cut-short', beside(block('m'), block('k')), block('ph'));
    journal = { inflight: [{ blockId: 'm', placeholderId: 'ph' }], emptied: [] };
    await moves.recover();
    expect(rex.draw('cut-short')).toEqual(['(m | k)']);
  });

  test('closes the sessions that were waiting to be closed', async () => {
    rex.sessions.push({ session_id: 'empty', label: 'empty', windows: [] });
    journal = { inflight: [], emptied: ['empty', 'two'] };
    await moves.recover();
    expect(rex.sessions.map((s) => s.session_id)).toEqual(['one', 'two', 'three']);
  });
});
