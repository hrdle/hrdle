#!/usr/bin/env bun
/**
 * Builds the keyboard's word list from Mozc's open dictionary, pinned to one
 * commit. The result is committed, so CI and a release never fetch the 60MB it
 * is made from; run this only to change the pin or what is kept.
 *
 *   bun scripts/build-kana-dictionary.ts [<directory holding dictionary_oss>]
 *
 * Without a directory the sources are fetched from GitHub at the pinned commit.
 */

import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { KANA_DICTIONARY, packWords } from '../shared/kana-dictionary';

const MOZC_COMMIT = '3ad5dc3e78f4104d9ce24ab573eb0767ce87052d';
/** Of the sources joined in the order of `FILES`, so a local copy is known to be the pinned one. */
const SOURCE_SHA256 = '19ce8f0423f8ad7743b177b64408f91e0f167b1ec8f1cf163e68f83669cc75ee';
const FILES = ['id.def', ...Array.from({ length: 10 }, (_, i) => `dictionary0${i}.txt`)];
/** More of one reading than this are words nobody picks from a band. */
const PER_READING = 6;
/**
 * Parts of speech left out: names, which outrank ordinary words of the same
 * reading (おね is a given name), forms that only stand before or after another
 * word, and those nobody writes any more (よろしゅう).
 */
const LEFT_OUT =
  /固有名詞|未然|仮定|命令|連用タ|連用ゴザイ|体言接続|ガル接続|文語|接尾|接頭|フィラー|アルファベット/;

const root = join(import.meta.dir, '..');
const out = join(root, 'backend/src/services/keyboard/mozc-words.txt.gz');
const local = process.argv[2];

async function source(name: string): Promise<string> {
  if (local) return Bun.file(join(local, name)).text();
  const url = `https://raw.githubusercontent.com/google/mozc/${MOZC_COMMIT}/src/data/dictionary_oss/${name}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

const texts: string[] = [];
const hash = createHash('sha256');
for (const name of FILES) {
  const text = await source(name);
  hash.update(text);
  texts.push(text);
}
const digest = hash.digest('hex');
if (digest !== SOURCE_SHA256) {
  console.error(`error: the sources are not Mozc ${MOZC_COMMIT.slice(0, 7)} (sha256 ${digest})`);
  process.exit(1);
}

const [idDef, ...dictionaries] = texts;
const partOfSpeech = idDef.split('\n').map((line) => line.split(' ')[1] ?? '');
const leftOut = (id: string) => LEFT_OUT.test(partOfSpeech[Number(id)] ?? '');

const cheapest = new Map<string, { reading: string; word: string; cost: number }>();
for (const line of dictionaries.flatMap((text) => text.split('\n'))) {
  const [reading, left, right, cost, word] = line.split('\t');
  if (!word || leftOut(left) || leftOut(right) || [...reading].length < 2) continue;
  // Half a word (角っ of 角っこ), which no part of speech here tells apart.
  if (reading.endsWith('っ')) continue;
  const key = `${reading}\t${word}`;
  const known = cheapest.get(key);
  if (!known || known.cost > Number(cost)) cheapest.set(key, { reading, word, cost: Number(cost) });
}

const taken = new Map<string, number>();
const kept = [...cheapest.values()]
  .sort((a, b) => a.cost - b.cost)
  .filter(({ reading }) => {
    const n = taken.get(reading) ?? 0;
    taken.set(reading, n + 1);
    return n < PER_READING;
  })
  .slice(0, KANA_DICTIONARY.words)
  .sort((a, b) => (a.reading < b.reading ? -1 : a.reading > b.reading ? 1 : a.cost - b.cost));

const text = packWords(kept);
const packed = gzipSync(text, { level: 9 });
await Bun.write(out, packed);
console.log(`${out}: ${kept.length} words, ${text.length} chars, ${packed.length} bytes gzipped`);
console.log(`set KANA_DICTIONARY.revision to '${createHash('sha256').update(text).digest('hex').slice(0, 12)}'`);
console.log('Update mozc-words.NOTICE.md beside it if the pin changed its license.');
