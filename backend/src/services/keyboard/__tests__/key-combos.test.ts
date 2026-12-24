import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'bun:test';
import { IDENTITY } from '../../../../../shared/identity';
import { KeyComboUseSchema } from '../../../../../shared/key-combos';

const dir = mkdtempSync(join(tmpdir(), 'key-combos-'));
process.env[IDENTITY.dataDirEnv] = dir;
const { KeyComboStore } = await import('../key-combos');

const DAY = 86_400_000;
let file = '';
let now = 0;
let n = 0;
const store = () => new KeyComboStore(() => file, () => now);

describe('the key combinations', () => {
  beforeEach(() => {
    process.env[IDENTITY.dataDirEnv] = dir;
    file = join(dir, `combos-${n++}.json`);
    now = Date.UTC(2026, 11, 1);
  });

  test('are counted by program, the most used first, and outlive a restart', async () => {
    const s = store();
    await s.used({ program: 'claude', combo: 'S-Tab' });
    now += DAY;
    await Promise.all([1, 2].map(() => s.used({ program: 'claude', combo: 'C-c' })));
    await s.used({ program: 'shell', combo: 'C-c' });
    expect(await store().counts()).toEqual([
      { program: 'claude', combo: 'C-c', count: 2, last: '2026-12-02' },
      { program: 'claude', combo: 'S-Tab', count: 1, last: '2026-12-01' },
      { program: 'shell', combo: 'C-c', count: 1, last: '2026-12-02' },
    ]);
  });

  test('of ninety days ago are dropped', async () => {
    const s = store();
    await s.used({ program: 'shell', combo: 'C-r' });
    now += 90 * DAY;
    expect(await s.counts()).toEqual([]);
    await s.used({ program: 'shell', combo: 'C-c' });
    expect((await s.counts()).map((c) => c.combo)).toEqual(['C-c']);
  });

  test('in a file that cannot be read are not written over', async () => {
    writeFileSync(file, '{');
    await expect(store().used({ program: 'shell', combo: 'C-c' })).rejects.toThrow('could not be read');
    expect(await Bun.file(file).text()).toBe('{');
  });

  test('are names of combinations and nothing else', () => {
    const ok = (combo: string) => KeyComboUseSchema.safeParse({ program: 'claude', combo }).success;
    expect(['C-c', 'C-Space', 'C-_', 'S-Tab', 'C-S-Left', 'S-Up'].every(ok)).toBe(true);
    expect(['c', 'S-a', 'C-cc', 'C-あ', 'Tab', ''].some(ok)).toBe(false);
    expect(KeyComboUseSchema.safeParse({ program: 'vim', combo: 'C-c' }).success).toBe(false);
  });
});
