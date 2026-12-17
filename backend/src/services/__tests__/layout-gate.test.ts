import { describe, expect, test } from 'bun:test';
import { readSettled, withLayoutGate } from '../layout-gate';

describe('layout gate', () => {
  test('a read waits for the move that is running', async () => {
    const order: string[] = [];
    const move = withLayoutGate(async () => {
      await Bun.sleep(10);
      order.push('moved');
    });
    const read = readSettled(async () => void order.push('read'));
    await Promise.all([move, read]);
    expect(order).toEqual(['moved', 'read']);
  });

  test('a read a move started under is made again', async () => {
    let arrangement = 'before';
    let reads = 0;
    const read = readSettled(async () => {
      reads++;
      const seen = arrangement;
      await Bun.sleep(10);
      return seen;
    });
    await withLayoutGate(async () => {
      arrangement = 'after';
    });
    expect(await read).toBe('after');
    expect(reads).toBe(2);
  });

  test('a move that failed lets the readers through', async () => {
    const move = withLayoutGate(async () => {
      throw new Error('refused');
    });
    expect(await move.catch((e: Error) => e.message)).toBe('refused');
    expect(await readSettled(async () => 'read')).toBe('read');
  });

  test('a failing read is not retried when no move overlapped it', async () => {
    let reads = 0;
    const failed = await readSettled(async () => {
      reads++;
      throw new Error('gone');
    }).catch((e: Error) => e.message);
    expect(failed).toBe('gone');
    expect(reads).toBe(1);
  });
});
