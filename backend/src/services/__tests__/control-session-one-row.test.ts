import { afterEach, describe, expect, test } from 'bun:test';
import { ControlSession } from '../control-session';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const cover = { edge: 'bottom' as const, rows: 14, col0: 0, col1: 47 };

describe('a size one row off', () => {
  const opened: ControlSession[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.destroy();
  });
  const harness = async () => {
    const session = new ControlSession('one-row');
    opened.push(session);
    // biome-ignore lint/suspicious/noExplicitAny: the relayout is what is counted, and it is private
    const s = session as any;
    const applied: string[] = [];
    s.applyLayout = async () => {
      applied.push(`${s.clientSize.cols}x${s.clientSize.rows}`);
    };
    await session.setClientSizeImmediate('phone', 47, 20);
    applied.length = 0;
    return { session, s, applied };
  };

  test('is taken once it has lasted, shorter or taller', async () => {
    const { session, applied } = await harness();
    session.setClientSize('phone', 47, 19);
    await wait(150);
    expect(applied).toEqual([]);
    await wait(250);
    session.setClientSize('phone', 47, 20);
    await wait(400);
    expect(applied).toEqual(['47x19', '47x20']);
  });

  test('is taken when the client keeps saying it', async () => {
    const { session, applied } = await harness();
    for (let i = 0; i < 10; i++) {
      session.setClientSize('phone', 47, 19);
      await wait(50);
    }
    expect(applied).toEqual(['47x19']);
  });

  // The client says it is back at the size it was last laid out at.
  test('is left alone while it goes back and forth', async () => {
    const { session, applied } = await harness();
    for (let i = 0; i < 10; i++) {
      session.setClientSize('phone', 47, i % 2 ? 20 : 19);
      await wait(60);
    }
    await wait(400);
    expect(applied).toEqual([]);
  });

  test('a larger change is not held, and replaces one that is', async () => {
    const { session, applied } = await harness();
    session.setClientSize('phone', 47, 19);
    session.setClientSize('phone', 47, 12);
    await wait(120);
    expect(applied).toEqual(['47x12']);
    await wait(350);
    expect(applied).toEqual(['47x12']);
  });

  test('takes nothing back from a device that claimed the size meanwhile', async () => {
    const { session, s, applied } = await harness();
    session.setClientSize('phone', 47, 19);
    session.setClientSize('tablet', 157, 39, true);
    await wait(450);
    expect(applied).toEqual(['157x39']);
    expect(s.activeClientId).toBe('tablet');
  });

  test('is forgotten when its client goes', async () => {
    const { session, applied } = await harness();
    session.setClientSize('phone', 47, 19);
    session.removeClientSize('phone');
    await wait(400);
    expect(applied).toEqual([]);
  });

  test('is not taken from a client that went and came back', async () => {
    const { session, s, applied } = await harness();
    session.setClientSize('tablet', 157, 39);
    session.setClientSize('phone', 47, 19);
    session.removeClientSize('phone');
    await session.setClientSizeImmediate('phone', 47, 19);
    await wait(400);
    expect(applied).toEqual(['157x39']);
    expect(s.activeClientId).toBe('tablet');
  });

  test('is taken once, with a cover sent while it was held', async () => {
    const { session, s, applied } = await harness();
    session.setClientSize('phone', 47, 19);
    await session.setSplitRatios([], { clientId: 'phone', cover });
    await wait(400);
    expect(s.clientSize).toEqual({ cols: 47, rows: 19, cover });
    expect(applied).toEqual(['47x19']);
  });
});
