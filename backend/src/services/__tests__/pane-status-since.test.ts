import { describe, expect, it } from 'bun:test';
import { PaneStatusClock } from '../pane-status-since';

describe('PaneStatusClock', () => {
  it('has no time for a state it did not see begin', () => {
    const clock = new PaneStatusClock();
    expect(clock.observe('a', 'working', 1000)).toBeNull();
    expect(clock.observe('a', 'working', 2000)).toBeNull();
  });

  it('dates a state from the poll that first saw it change', () => {
    const clock = new PaneStatusClock();
    clock.observe('a', 'working', 1000);
    expect(clock.observe('a', 'done', 5000)).toBe(5000);
    expect(clock.observe('a', 'done', 9000)).toBe(5000);
    expect(clock.observe('a', 'idle', 12000)).toBe(12000);
  });

  it('keeps panes apart', () => {
    const clock = new PaneStatusClock();
    clock.observe('a', 'working', 1000);
    clock.observe('b', 'working', 1000);
    expect(clock.observe('a', 'idle', 2000)).toBe(2000);
    expect(clock.observe('b', 'working', 3000)).toBeNull();
  });

  it('dates each run of a program, which reports nothing in between', () => {
    const clock = new PaneStatusClock();
    const pane = (status?: 'working' | 'done') => ({ programStatus: status && { app: 'kimi-code', status } });
    expect(clock.observePane('a', pane(), 1000)).toBeNull();
    expect(clock.observePane('a', pane('working'), 2000)).toBe(2000);
    expect(clock.observePane('a', pane(), 3000)).toBeNull();
    expect(clock.observePane('a', pane('working'), 4000)).toBe(4000);
    clock.retain(new Set(['a']));
    expect(clock.observePane('a', pane('working'), 5000)).toBe(4000);
    clock.retain(new Set());
    expect(clock.observePane('a', pane('working'), 6000)).toBeNull();
  });

  it("an agent's first status has no time, whatever the pane ran before it", () => {
    const clock = new PaneStatusClock();
    clock.observePane('a', {}, 1000);
    expect(clock.observePane('a', { agent: 'claude', agentStatus: 'idle' }, 2000)).toBeNull();
    expect(clock.observePane('a', { agent: 'claude', agentStatus: 'working' }, 3000)).toBe(3000);
  });

  it('says nothing for a pane with no status', () => {
    const clock = new PaneStatusClock();
    expect(clock.observe('a', undefined, 1000)).toBeNull();
  });

  it('forgets a pane that has gone, so a reused id starts over', () => {
    const clock = new PaneStatusClock();
    clock.observe('a', 'working', 1000);
    clock.observe('a', 'idle', 2000);
    clock.retain(new Set(['b']));
    expect(clock.observe('a', 'idle', 9000)).toBeNull();
  });
});
