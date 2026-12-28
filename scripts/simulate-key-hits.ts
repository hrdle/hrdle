#!/usr/bin/env bun
/**
 * How many presses reach the wrong key, with and without the next key guessed,
 * for fingers that land off the middle of a key by a normal distribution.
 *
 *   bun scripts/simulate-key-hits.ts [<corpus.json>]
 *
 * The corpus is `{"kana": ["せっていをひらく", ...], "en": ["open", ...]}`: text
 * as it is typed, that the guesses were not made from. Without one, the
 * English is the app's own strings, and kana is left out for want of readings.
 * Whether a flick then goes the right way is not simulated.
 */

import { join } from 'node:path';
import { type HitKey, keyFor, spreadOf } from '../frontend/src/keyboard/hit-areas';
import { ALPHA_LAYOUT, CASE_KEY, DAKUTEN_KEY, KANA_LAYOUT } from '../frontend/src/keyboard/layouts';
import { PC_ROWS } from '../frontend/src/keyboard/layers';
import { DAKUTEN_PRESS, type NextKey, pressesOf } from '../frontend/src/keyboard/next-key';
import { englishNextKey, kanaNextKey } from '../frontend/src/keyboard/predicted-keys';
import { KanaDictionary } from '../shared/kana-dictionary';

const root = join(import.meta.dir, '..');
const SPREADS = [8, 10, 12, 15, 18];
const PRESSES = 60_000;

/** A key and what it can type; one that is not guessed has none, and is there to be hit by mistake. */
interface Drawn extends HitKey<string> {
  presses: string | null;
}

const PHONE = 393;
const PAD = 6;

/** The twelve keys and the two columns beside them, as SoftKeyboard draws them on a phone. */
function twelve(faces: readonly string[]): Drawn[] {
  const unit = (PHONE - 2 * PAD - 4 * 5) / (2 + 3 * 1.32);
  const widths = [1, 1.32, 1.32, 1.32, 1].map((w) => w * unit);
  return Array.from({ length: 20 }, (_, i) => {
    const [row, col] = [Math.floor(i / 5), i % 5];
    const left = PAD + widths.slice(0, col).reduce((a, b) => a + b + 5, 0);
    const presses = col === 0 || col === 4 ? null : faces[row * 3 + col - 1];
    return { key: `${i}`, left, right: left + widths[col], top: row * 57, bottom: row * 57 + 52, chance: 0, presses };
  });
}

function pc(): Drawn[] {
  const column = (PHONE - 2 * PAD - 25 * 3) / 26 + 3;
  const height = (4 * 52 - 5) / 5;
  const startsAt = [0, 0, 1, 3];
  return PC_ROWS.flatMap((row, r) =>
    row.map((pair, i) => {
      const left = PAD + (startsAt[r] + i * 2) * column;
      return { key: pair, left, right: left + 2 * column - 3, top: r * (height + 5), bottom: r * (height + 5) + height, chance: 0, presses: pair[0] };
    }),
  );
}

/** The same numbers every run. */
function normals(seed: number): () => number {
  let s = seed;
  const uniform = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 1) / 4294967297;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** The key under the finger, or the nearest: a browser gives a touch in a gap to the button beside it. */
function drawnAt(keys: readonly Drawn[], x: number, y: number): Drawn {
  const away = (k: Drawn) => Math.hypot(Math.max(k.left - x, x - k.right, 0), Math.max(k.top - y, y - k.bottom, 0));
  return keys.reduce((best, k) => (away(k) < away(best) ? k : best));
}

function simulate(name: string, keys: Drawn[], next: NextKey, texts: readonly string[], strong: boolean) {
  const typed = texts.flatMap((text) => pressesOf(text));
  const guessed = keys.filter((k) => k.presses !== null);
  const reach = spreadOf(strong, name === 'kana');
  console.log(`\n${name}${strong ? ', strong' : ''}: ${typed.length} presses of text, ${PRESSES} simulated for each spread`);
  console.log('spread   off      on       fewer   made right  made wrong');
  for (const spread of SPREADS) {
    const normal = normals(1);
    let [off, on, right, wrong, n] = [0, 0, 0, 0, 0];
    for (let i = 0; n < PRESSES; i++) {
      const { before, press } = typed[i % typed.length];
      const meant = guessed.find((k) => k.presses?.includes(press));
      if (!meant) continue;
      n++;
      const x = (meant.left + meant.right) / 2 + normal() * spread;
      const y = (meant.top + meant.bottom) / 2 + normal() * spread;
      const drawn = drawnAt(keys, x, y);
      for (const k of guessed) k.chance = next.chance(before, k.presses ?? '');
      const aimed = drawn.presses === null ? drawn.key : (keyFor(x, y, guessed, reach) ?? drawn.key);
      const [offWrong, onWrong] = [drawn.key !== meant.key, aimed !== meant.key];
      off += +offWrong;
      on += +onWrong;
      right += +(offWrong && !onWrong);
      wrong += +(onWrong && !offWrong);
    }
    const percent = (v: number) => `${((100 * v) / n).toFixed(2)}%`.padEnd(8);
    console.log(`${`${spread}px`.padEnd(8)} ${percent(off)} ${percent(on)} ${`${(100 * (1 - on / off)).toFixed(0)}%`.padEnd(7)} ${percent(right)}    ${percent(wrong)}`);
  }
}

const given = process.argv[2];
const strings = (o: unknown): string[] => (typeof o === 'string' ? [o] : Object.values(o as object).flatMap(strings));
const corpus: { kana?: string[]; en: string[] } = given
  ? await Bun.file(given).json()
  : {
      en: strings(await Bun.file(join(root, 'frontend/src/i18n/locales/en.json')).json()).flatMap(
        (s) => s.replace(/\{\{.*?\}\}|<.*?>/g, ' ').toLowerCase().match(/[a-z]{2,}/g) ?? [],
      ),
    };

if (corpus.kana) {
  const packed = await Bun.file(join(root, 'backend/src/services/keyboard/mozc-words.txt.gz')).bytes();
  const kana = await kanaNextKey(await KanaDictionary.unpack(new TextDecoder().decode(Bun.gunzipSync(packed))));
  for (const strong of [false, true]) simulate('kana', twelve(KANA_LAYOUT.map((k) => (k[0] === DAKUTEN_KEY ? DAKUTEN_PRESS : k.join('')))), kana, corpus.kana, strong);
}
const english = englishNextKey([]);
for (const strong of [false, true]) simulate('letters', twelve(ALPHA_LAYOUT.map((k) => (k[0] === CASE_KEY ? '' : k.join('')))), english, corpus.en, strong);
for (const strong of [false, true]) simulate("a PC's keys", pc(), english, corpus.en, strong);
