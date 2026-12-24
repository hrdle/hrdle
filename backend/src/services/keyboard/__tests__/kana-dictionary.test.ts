import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { KANA_DICTIONARY, KanaDictionary, packWords } from '../../../../../shared/kana-dictionary';

const WORDS = [
  { reading: 'かく', word: '書く', cost: 3000 },
  { reading: 'かくにん', word: '確認', cost: 4000 },
  { reading: 'かくにん', word: 'かくにん', cost: 5000 },
  { reading: 'かくにんがめん', word: '確認画面', cost: 3800 },
  { reading: 'かくじつ', word: '確実', cost: 9000 },
].sort((a, b) => (a.reading < b.reading ? -1 : a.reading > b.reading ? 1 : a.cost - b.cost));

describe('KanaDictionary', () => {
  it('unpacks what was packed', async () => {
    const dictionary = await KanaDictionary.unpack(packWords(WORDS));
    expect(dictionary.size).toBe(WORDS.length);
    expect(dictionary.exact('かくにん')).toEqual(['確認', 'かくにん']);
    expect(dictionary.exact('かくに')).toEqual([]);
  });

  it('offers one word of each longer reading, and puts back the ones with more left to type', async () => {
    const dictionary = await KanaDictionary.unpack(packWords(WORDS));
    expect(dictionary.beginning('かく', 3).map((w) => w.word)).toEqual(['確認', '確認画面', '確実']);
    expect(dictionary.beginning('かく', 1).map((w) => w.word)).toEqual(['確認']);
    expect(dictionary.beginning('かくにんがめん', 3)).toEqual([]);
  });
});

describe('the list that is shipped', () => {
  const packed = Bun.file(join(import.meta.dir, '..', 'mozc-words.txt.gz'));

  it('is the one its revision names', async () => {
    const text = gunzipSync(await packed.bytes());
    expect(createHash('sha256').update(text).digest('hex').slice(0, 12)).toBe(KANA_DICTIONARY.revision);
  });

  it('goes on from an unfinished reading and has the other words of a finished one', async () => {
    const dictionary = await KanaDictionary.unpack(gunzipSync(await packed.bytes()).toString());
    expect(dictionary.size).toBe(KANA_DICTIONARY.words);
    expect(dictionary.beginning('おね', 3).map((w) => w.word)).toEqual(['お願い', 'お願いします', 'お姉さん']);
    expect(dictionary.exact('こうせい')).toEqual(expect.arrayContaining(['構成', '公正', '校正', '更生']));
  });
});
