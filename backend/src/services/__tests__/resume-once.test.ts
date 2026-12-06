import { describe, expect, test } from 'bun:test';
import { ResumeOnce } from '../resume-once';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('ResumeOnce', () => {
  test('requests that arrive together share one start', async () => {
    const once = new ResumeOnce<string>(60_000);
    const gate = deferred<string>();
    let starts = 0;
    const start = () => {
      starts++;
      return gate.promise;
    };
    const runs = [1, 2, 3].map(() => once.run('claude:abc', start, () => true));
    gate.resolve('w1');
    const results = await Promise.all(runs);
    expect(starts).toBe(1);
    expect(results.map((r) => r.value)).toEqual(['w1', 'w1', 'w1']);
    expect(results.map((r) => r.reused)).toEqual([false, true, true]);
  });

  test('a repeat within the hold gets the workspace already opened', async () => {
    let now = 0;
    const once = new ResumeOnce<string>(60_000, () => now);
    let starts = 0;
    const start = async () => `w${++starts}`;
    await once.run('k', start, () => true);
    now = 59_000;
    const second = await once.run('k', start, () => true);
    expect(second).toEqual({ value: 'w1', reused: true });
    expect(starts).toBe(1);
  });

  test('past the hold a request starts again', async () => {
    let now = 0;
    const once = new ResumeOnce<string>(60_000, () => now);
    let starts = 0;
    const start = async () => `w${++starts}`;
    await once.run('k', start, () => true);
    now = 60_000;
    expect(await once.run('k', start, () => true)).toEqual({ value: 'w2', reused: false });
  });

  test('a workspace closed since is not handed out', async () => {
    const once = new ResumeOnce<string>(60_000);
    let starts = 0;
    const start = async () => `w${++starts}`;
    await once.run('k', start, () => true);
    expect(await once.run('k', start, () => false)).toEqual({ value: 'w2', reused: false });
  });

  test('a failed start is shared with those waiting on it, then retried', async () => {
    const once = new ResumeOnce<string>(60_000);
    const gate = deferred<string | null>();
    let starts = 0;
    const failing = () => {
      starts++;
      return gate.promise;
    };
    const runs = [once.run('k', failing, () => true), once.run('k', failing, () => true)];
    gate.resolve(null);
    expect((await Promise.all(runs)).map((r) => r.value)).toEqual([null, null]);
    expect(starts).toBe(1);
    expect(await once.run('k', async () => 'w9', () => true)).toEqual({ value: 'w9', reused: false });
  });

  test('a start that throws counts as a failure', async () => {
    const once = new ResumeOnce<string>(60_000);
    const result = await once.run('k', () => Promise.reject(new Error('boom')), () => true);
    expect(result).toEqual({ value: null, reused: false });
  });

  test('different conversations do not share', async () => {
    const once = new ResumeOnce<string>(60_000);
    const a = await once.run('a', async () => 'wa', () => true);
    const b = await once.run('b', async () => 'wb', () => true);
    expect([a.value, b.value]).toEqual(['wa', 'wb']);
  });
});
