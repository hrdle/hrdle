import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpaceSummary } from '../../../../../shared/types';
import { arrangeSpaces, readSpaceMenu, updateSpaceMenu, withHidden, withOrder, withoutSpace } from '../space-menu';

const space = (name: string): SpaceSummary => ({ name, title: name, updatedAt: '2026-12-04T00:00:00Z' });
const names = (list: SpaceSummary[]) => list.map((s) => s.name);

describe('arrangeSpaces', () => {
  test('a space never placed goes on top, the rest keep their order', () => {
    const newestFirst = [space('fresh'), space('b'), space('a')];
    const out = arrangeSpaces(newestFirst, { order: ['a', 'b'], hidden: [] });
    expect(names(out.spaces)).toEqual(['fresh', 'a', 'b']);
  });

  test('hidden spaces leave the list and stay reachable', () => {
    const out = arrangeSpaces([space('a'), space('b')], { order: ['a', 'b'], hidden: ['a'] });
    expect(names(out.spaces)).toEqual(['b']);
    expect(names(out.hidden)).toEqual(['a']);
  });
});

describe('menu updates', () => {
  test('reordering the visible list keeps a hidden space placed', () => {
    const state = { order: ['a', 'h', 'b'], hidden: ['h'] };
    expect(withOrder(state, ['b', 'a']).order).toEqual(['b', 'a', 'h']);
  });

  test('hide and restore', () => {
    const hidden = withHidden({ order: [], hidden: [] }, 'a', true);
    expect(hidden.hidden).toEqual(['a']);
    expect(withHidden(hidden, 'a', false).hidden).toEqual([]);
  });

  test('persists in the main folder and survives a missing file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'space-menu-'));
    expect(await readSpaceMenu(folder)).toEqual({ order: [], hidden: [] });
    await updateSpaceMenu(folder, (s) => withOrder(s, ['x', 'y']));
    await updateSpaceMenu(folder, (s) => withHidden(s, 'y', true));
    expect(await readSpaceMenu(folder)).toEqual({ order: ['x', 'y'], hidden: ['y'] });
  });
});

describe('withoutSpace', () => {
  test('forgets the name in both the order and the hidden list', () => {
    expect(withoutSpace({ order: ['a', 'b'], hidden: ['b', 'c'] }, 'b')).toEqual({ order: ['a'], hidden: ['c'] });
  });
});
