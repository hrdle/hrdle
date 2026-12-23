import { describe, expect, test } from 'bun:test';
import { sameCover } from '../../../../shared/pane-cover';
import { ControlSession } from '../control-session';

describe('sameCover', () => {
  test('a cover of no rows is no cover', () => {
    expect(sameCover(undefined, { edge: 'bottom', rows: 0, col0: 80, col1: 160 })).toBe(true);
    expect(sameCover(undefined, undefined)).toBe(true);
  });

  test('a cover that moves, grows, changes edge, appears or goes is a change', () => {
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'top', rows: 17, col0: 80, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 17, col0: 80, col1: 160 })).toBe(true);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 17, col0: 81, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 18, col0: 80, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, undefined)).toBe(false);
    expect(sameCover(undefined, { edge: 'bottom', rows: 17, col0: 80, col1: 160 })).toBe(false);
  });
});

describe('a cover sent with split ratios', () => {
  const cover = { edge: 'bottom' as const, rows: 14, col0: 94, col1: 157 };
  const harness = async () => {
    const session = new ControlSession('ratios-with-cover');
    const layouts: number[] = [];
    // biome-ignore lint/suspicious/noExplicitAny: the relayout is what is counted, and it is private
    const s = session as any;
    s.applyLayout = async () => {
      layouts.push(layouts.length);
    };
    await session.setClientSizeImmediate('tablet', 157, 39);
    layouts.length = 0;
    return { session, s, layouts };
  };

  test('the size owner gets one relayout with the new cover', async () => {
    const { session, s, layouts } = await harness();
    await session.setSplitRatios([], { clientId: 'tablet', cover });
    expect(layouts.length).toBe(1);
    expect(s.clientSize).toEqual({ cols: 157, rows: 39, cover });
    session.destroy();
  });

  test('the same cover changes nothing', async () => {
    const { session, layouts } = await harness();
    await session.setSplitRatios([], { clientId: 'tablet', cover: undefined });
    expect(layouts.length).toBe(0);
    session.destroy();
  });

  test('another client keeps its cover to itself', async () => {
    const { session, s, layouts } = await harness();
    await session.setSplitRatios([], { clientId: 'phone', cover });
    expect(layouts.length).toBe(0);
    expect(s.clientSize.cover).toBeUndefined();
    session.destroy();
  });
});
