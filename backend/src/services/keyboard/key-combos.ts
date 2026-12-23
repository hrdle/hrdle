/**
 * How often each key combination is used on the own keyboard, in what program,
 * so that the ones worth a button of their own can be told. By the day, for old
 * habits to drop out.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { KeyComboCount, KeyComboUse } from '../../../../shared/key-combos';
import { atomicWriteFile, createMutationLock, ensureDataDir, getDataDir } from '../../utils/storage';

const FILE_NAME = 'keyboard-combos.json';
const KEPT_DAYS = 90;
const DAY_MS = 86_400_000;

/** Day, then program, then combination. */
const FileSchema = z.object({ days: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.number()))) });
type Days = z.infer<typeof FileSchema>['days'];

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export class KeyComboStore {
  private days: Days | null = null;
  private readonly withLock = createMutationLock();

  constructor(
    private readonly path = () => join(getDataDir(), FILE_NAME),
    private readonly now = () => Date.now(),
  ) {}

  /** The most used first. */
  counts(): Promise<KeyComboCount[]> {
    return this.withLock(async () => {
      const totals = new Map<string, KeyComboCount>();
      for (const [day, programs] of Object.entries(this.kept(await this.load())).sort(([a], [b]) => a.localeCompare(b))) {
        for (const [program, combos] of Object.entries(programs)) {
          for (const [combo, count] of Object.entries(combos)) {
            const key = `${program} ${combo}`;
            totals.set(key, {
              program: program as KeyComboUse['program'],
              combo,
              count: (totals.get(key)?.count ?? 0) + count,
              last: day,
            });
          }
        }
      }
      return [...totals.values()].sort((a, b) => b.count - a.count);
    });
  }

  used({ program, combo }: KeyComboUse): Promise<void> {
    return this.withLock(async () => {
      const days = this.kept(await this.load());
      const today = dayOf(this.now());
      const programs = days[today] ?? {};
      const combos = programs[program] ?? {};
      days[today] = { ...programs, [program]: { ...combos, [combo]: (combos[combo] ?? 0) + 1 } };
      await ensureDataDir();
      await atomicWriteFile(this.path(), JSON.stringify({ days }), 0o600);
      this.days = days;
    });
  }

  private kept(days: Days): Days {
    const oldest = dayOf(this.now() - KEPT_DAYS * DAY_MS);
    return Object.fromEntries(Object.entries(days).filter(([day]) => day > oldest));
  }

  /** A file that is there and cannot be read is an error, never an empty one: the next use would be written over it. */
  private async load(): Promise<Days> {
    if (this.days) return this.days;
    try {
      this.days = FileSchema.parse(JSON.parse(await readFile(this.path(), 'utf8'))).days;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('the key combinations could not be read');
      this.days = {};
    }
    return this.days;
  }
}

export const keyCombos = new KeyComboStore();
