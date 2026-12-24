/**
 * The words picked on the keyboard, kept here so a phone and a tablet offer the
 * same ones. They are pieces of what the person wrote: the file is readable by
 * its owner alone, and nothing here logs a word or a reading.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { type LearnedChange, LearnedList, type LearnedWord } from '../../../../shared/learned-words';
import { atomicWriteFile, createMutationLock, ensureDataDir, getDataDir } from '../../utils/storage';

const FILE_NAME = 'keyboard-learned.json';

const FileSchema = z.object({
  words: z.array(
    z.object({ reading: z.string(), word: z.string(), picks: z.number(), last: z.number() }),
  ),
});

export class LearnedWordStore {
  private list: LearnedList | null = null;
  private readonly withLock = createMutationLock();

  constructor(
    private readonly path = () => join(getDataDir(), FILE_NAME),
    private readonly now = () => Date.now(),
  ) {}

  words(): Promise<readonly LearnedWord[]> {
    return this.withLock(async () => (await this.load()).words);
  }

  apply(change: LearnedChange): Promise<void> {
    return this.withLock(async () => {
      const list = await this.load();
      list.apply(change, this.now());
      await this.save(list);
    });
  }

  undo(id: string): Promise<boolean> {
    return this.withLock(async () => {
      const list = await this.load();
      if (!list.undo(id)) return false;
      await this.save(list);
      return true;
    });
  }

  /** Works on a file that cannot be read too: this is the way out of one. */
  clear(): Promise<void> {
    return this.withLock(async () => {
      const list = this.list ?? new LearnedList();
      list.clear();
      await this.save(list);
      this.list = list;
    });
  }

  /** A file that is there and cannot be read is an error, never an empty list: the next word would be written over it. */
  private async load(): Promise<LearnedList> {
    if (this.list) return this.list;
    let words: LearnedWord[] = [];
    try {
      words = FileSchema.parse(JSON.parse(await readFile(this.path(), 'utf8'))).words;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        // The parser's own message quotes the file.
        throw new Error('the learned words could not be read');
      }
    }
    this.list = new LearnedList(words);
    return this.list;
  }

  private async save(list: LearnedList): Promise<void> {
    await ensureDataDir();
    try {
      await atomicWriteFile(this.path(), JSON.stringify({ words: list.words }), 0o600);
    } catch (err) {
      // What is in memory must not run ahead of the file.
      this.list = null;
      throw err;
    }
  }
}

export const learnedWords = new LearnedWordStore();
