import { describe, expect, test } from 'bun:test';
import type { BlockInfo, ExtendedSessionResponse, WindowInfo } from '../../../../shared/types';
import { withPaneNames } from '../glasses-pane-names';

const pane = (n: number, over: Partial<BlockInfo> = {}) =>
  ({ blockId: `block:${n}`, windowId: 'w1', isActive: n === 1, agent: 'claude', ...over }) as BlockInfo;
const tab = (id: string, label: string) => ({ id, label, blockCount: 1, active: id === 'w1' }) as WindowInfo;
const labels = (blocks: BlockInfo[], windows?: WindowInfo[]) =>
  withPaneNames([{ id: 's', name: 's', blocks, windows } as unknown as ExtendedSessionResponse])[0].blocks?.map((b) => b.label);

describe('withPaneNames', () => {
  test('an unnamed pane is called by what runs in it', () => {
    expect(labels([pane(1)])).toEqual(['Claude']);
    expect(labels([pane(1, { agent: undefined, program: 'kimi' })])).toEqual(['kimi']);
    expect(labels([pane(1, { agent: undefined, currentCommand: 'zsh' })])).toEqual(['zsh']);
  });

  test('a name a person gave stays, and two panes never share one', () => {
    expect(labels([pane(1, { label: 'Claude' }), pane(2), pane(3)])).toEqual(['Claude', 'Claude 2', 'Claude 3']);
  });

  test('a named tab names its only pane, and is kept in front when it has several', () => {
    const tabs = [tab('w1', 'review'), tab('w2', '2')];
    expect(labels([pane(1), pane(2, { windowId: 'w2' })], tabs)).toEqual([undefined, 'Claude']);
    expect(labels([pane(1), pane(2, { agent: 'codex' })], tabs)).toEqual(['review Claude', 'review Codex']);
  });

  test('the list handed in is left as it was, since browsers are sent it too', () => {
    const block = pane(1);
    labels([block]);
    expect(block.label).toBeUndefined();
  });
});
