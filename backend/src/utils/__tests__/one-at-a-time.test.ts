import { expect, test } from 'bun:test';
import { oneAtATime } from '../one-at-a-time';

test('calls made during a run share the one after it', async () => {
  let running = 0;
  let most = 0;
  let runs = 0;
  const call = oneAtATime(async () => {
    most = Math.max(most, ++running);
    const mine = ++runs;
    await Bun.sleep(10);
    running--;
    return mine;
  });
  const first = call();
  const during = [call(), call(), call()];
  expect(await first).toBe(1);
  expect(await Promise.all(during)).toEqual([2, 2, 2]);
  expect(await call()).toBe(3);
  expect(most).toBe(1);
});

test('a run that fails or never ends does not stop the next', async () => {
  let n = 0;
  const call = oneAtATime(() => {
    n++;
    if (n === 1) return Promise.reject(new Error('no'));
    if (n === 3) return new Promise<number>(() => {});
    return Promise.resolve(n);
  }, 20);
  const failed = call();
  const next = call();
  await expect(failed).rejects.toThrow('no');
  expect(await next).toBe(2);
  void call();
  expect(await call()).toBe(4);
});
