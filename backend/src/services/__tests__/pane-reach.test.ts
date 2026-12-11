import { describe, expect, test } from 'bun:test';
import { PaneIdSchema, TabIdSchema } from '../../../../shared/types';
import { ControlSession } from '../control-session';

describe('pane ids accepted at the wire boundary', () => {
  test('PaneIdSchema accepts the tmux-shaped ids', () => {
    expect(PaneIdSchema.safeParse('%1').success).toBe(true);
    expect(PaneIdSchema.safeParse('%A').success).toBe(true);
    expect(PaneIdSchema.safeParse('%10').success).toBe(true);
  });

  test('and still rejects anything that could reach herdr as something else', () => {
    expect(PaneIdSchema.safeParse('%1:p2').success).toBe(false);
    expect(PaneIdSchema.safeParse('%').success).toBe(false);
    expect(PaneIdSchema.safeParse('1').success).toBe(false);
    expect(PaneIdSchema.safeParse('%../x').success).toBe(false);
  });
});

describe('tab ids accepted at the wire boundary', () => {
  test('TabIdSchema accepts the ids herdr hands out', () => {
    expect(TabIdSchema.safeParse('w1:t1').success).toBe(true);
    expect(TabIdSchema.safeParse('w7T:tD').success).toBe(true);
    expect(TabIdSchema.safeParse('w7T:t10').success).toBe(true);
  });

  test('and still rejects anything that is not one tab of one workspace', () => {
    expect(TabIdSchema.safeParse('w7T:t').success).toBe(false);
    expect(TabIdSchema.safeParse('w7T:pD').success).toBe(false);
    expect(TabIdSchema.safeParse('w7T:tD:p1').success).toBe(false);
    expect(TabIdSchema.safeParse('tD').success).toBe(false);
    expect(TabIdSchema.safeParse('w7T:t../x').success).toBe(false);
  });
});

/**
 * Focusing a pane is how the workspace list opens one, and the list spans every
 * tab while the split tree holds only the live one. Without the tab check the
 * focus resolves to nothing and the terminal stays where it was — the user taps
 * one pane and gets another, silently.
 */
describe('focusing a pane reaches across tabs', () => {
  test('selectPane asks for the pane to be brought into view first', async () => {
    const session = new ControlSession('focus-across-tabs');
    const asked: string[] = [];
    session.ensurePaneReachable = async (blockId: string) => {
      asked.push(blockId);
      return false;
    };

    // No workspace is attached, so the focus RPC never leaves the process:
    // what is under test is that the tab check happens at all.
    await session.selectPane('%3');

    expect(asked).toEqual(['%3']);
    session.destroy();
  });
});
