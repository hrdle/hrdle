import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LearnedChange, LearnedList, MAX_LEARNED, worthLearning } from '../../../../../shared/learned-words';
import { LearnedWordStore } from '../learned-words';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

let next = 0;
const use = (reading: string, word: string, chosen = true): LearnedChange => ({
  id: `change-${next++}`,
  kind: 'use',
  reading,
  word,
  chosen,
});

describe('LearnedList', () => {
  it('puts a word before the conversion once it is picked twice in a row', () => {
    const list = new LearnedList();
    list.apply(use('こうせい', '校正'), 1);
    expect(list.leading('こうせい')).toBeUndefined();
    list.apply(use('こうせい', '校正'), 2);
    expect(list.leading('こうせい')).toBe('校正');
    list.apply(use('こうせい', '構成'), 3);
    expect(list.leading('こうせい')).toBeUndefined();
    expect(list.exact('こうせい')).toEqual(['構成', '校正']);
    list.apply(use('こうせい', '校正'), 4);
    expect(list.leading('こうせい')).toBe('校正');
  });

  it('never lets a word lead for having gone in as it stood', () => {
    const list = new LearnedList();
    for (let i = 0; i < 5; i++) list.apply(use('かいとう', '回答', false), i);
    expect(list.leading('かいとう')).toBeUndefined();
    expect(list.beginning('か', 3).map((w) => w.word)).toEqual(['回答']);
  });

  it('takes a change back whole, the words it had set back included', () => {
    const list = new LearnedList();
    list.apply(use('こうせい', '校正'), 1);
    list.apply(use('こうせい', '校正'), 2);
    const before = [...list.words];
    const slip = use('こうせい', '更生');
    list.apply(slip, 3);
    expect(list.undo(slip.id)).toBe(true);
    expect(list.words).toEqual(before);
    expect(list.undo(slip.id)).toBe(false);
  });

  it('does not take back a change once its reading was used again', () => {
    const list = new LearnedList();
    const first = use('こうせい', '校正');
    list.apply(first, 1);
    list.apply(use('おねがい', 'お願い'), 2);
    list.apply(use('こうせい', '構成'), 3);
    expect(list.undo(first.id)).toBe(false);
    expect(list.exact('こうせい')).toEqual(['構成', '校正']);
  });

  it('forgets one word and leaves the others of its reading', () => {
    const list = new LearnedList();
    list.apply(use('こうせい', '校正'), 1);
    list.apply(use('こうせい', '構成'), 2);
    list.apply({ ...use('こうせい', '構成'), kind: 'forget' }, 3);
    expect(list.exact('こうせい')).toEqual(['校正']);
  });

  it('drops the words unused for longest past its limit', () => {
    const list = new LearnedList();
    list.replace(Array.from({ length: MAX_LEARNED }, (_, i) => ({ reading: 'あ', word: `w${i}`, picks: 1, last: i })));
    list.apply(use('い', '胃'), MAX_LEARNED);
    expect(list.words).toHaveLength(MAX_LEARNED);
    expect(list.has('い', '胃')).toBe(true);
    expect(list.has('あ', 'w0')).toBe(false);
  });

  it('is told apart from what is not worth learning', () => {
    expect(worthLearning('は', 'は', false)).toBe(false);
    expect(worthLearning('できる', 'できる', true)).toBe(true);
    expect(worthLearning('お'.repeat(17), '長い文', true)).toBe(false);
  });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kbd-learned-'));
  dirs.push(dir);
  const path = join(dir, 'learned.json');
  let clock = 0;
  const open = () => new LearnedWordStore(() => path, () => ++clock);
  return { path, open };
}

describe('LearnedWordStore', () => {
  it('keeps the words for the next start, readable by their owner alone', async () => {
    const { path, open } = setup();
    await open().apply(use('おねがい', 'お願い'));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect((await open().words()).map((w) => w.word)).toEqual(['お願い']);
  });

  it('loses none of several changes made at once', async () => {
    const { open } = setup();
    const store = open();
    await Promise.all(['確認', '修正', '変更'].map((word) => store.apply(use('よみ', word))));
    expect(await store.words()).toHaveLength(3);
    expect(await open().words()).toHaveLength(3);
  });

  it('writes nothing over a file it cannot read, and says nothing of what is in it', async () => {
    const { path, open } = setup();
    writeFileSync(path, '{"words":[{"reading":"ひみつ"');
    const store = open();
    const err = await store.apply(use('おねがい', 'お願い')).catch((e: Error) => e);
    expect(String(err)).not.toContain('ひみつ');
    expect(readFileSync(path, 'utf8')).toContain('ひみつ');
    await store.clear();
    expect(await store.words()).toEqual([]);
  });
});
