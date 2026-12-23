/**
 * The vocabulary the local engine is given with an utterance.
 *
 * Unlike Whisper's prompt this is not a hint: the engine listens for each
 * keyword's *reading*, the kana it would otherwise write, and writes the
 * keyword in its place. A Latin name without a reading therefore does nothing
 * (`Hrdle` alone was written 0 times in 20; `Hrdle=ハードル`, 20 in 20).
 */

import { type VocabularyEntry, parseVocabularyEntry } from '../../../../shared/stt-vocabulary';
import { isGlossaryTerm } from '../stt-prompt';
import { correctionReadings } from '../stt-corrections';

/**
 * Words the keywords must not take. `グラス` is said here all day and was
 * written as `Groq` (read グロック) until it was listed for itself.
 */
const GUARDS = ['グラス', 'グラスアプリ'];

/**
 * Ordinary phrases that hold a word a name is read as. The engine cannot tell
 * "the hurdle is high" from a product called Hurdle, since they are the same
 * sound, so a keyword written into one of these is taken back out.
 *
 * Restored afterwards rather than listed as keywords of their own: listed,
 * they pull on every sentence that starts like them, and `Hrdle` went from 20
 * right in 20 to 11.
 */
const ORDINARY_PHRASES = [
  'ハードルが高',
  'ハードルが低',
  'ハードルを下げ',
  'ハードルを上げ',
  'ハードルを越え',
  'ハードルをなく',
  'ハードルを無く',
  '心理的なハードル',
  'メートルハードル',
  'mハードル',
  'ティラノサウルスレックス',
];

/**
 * This session's words, then the names the correction table already knows how
 * to spell. The glossary is left out even where a workspace holds a copy of
 * it: the engine writes those words correctly by itself, and each one listed
 * cost the names some accuracy.
 */
export function localSttKeywords(sessionEntries: VocabularyEntry[]): string[] {
  const entries = new Map<string, VocabularyEntry>();
  for (const entry of [...sessionEntries, ...correctionReadings()]) {
    if (entry.readings.length === 0 && isGlossaryTerm(entry.written)) continue;
    const key = entry.written.toLowerCase();
    const known = entries.get(key);
    if (!known || (known.readings.length === 0 && entry.readings.length > 0)) entries.set(key, entry);
  }
  return [
    ...[...entries.values()].map(({ written, readings }) =>
      readings.length ? `${written}=${readings.join(',')}` : written,
    ),
    ...GUARDS,
  ];
}

/** The terms the engine would not write as given: Latin ones nobody has said how to say. */
export function termsWithoutReading(terms: string[]): string[] {
  const known = new Set(correctionReadings().map((entry) => entry.written.toLowerCase()));
  return terms.filter((term) => {
    const { written, readings } = parseVocabularyEntry(term);
    return /[a-z]/i.test(written) && readings.length === 0 && !known.has(written.toLowerCase());
  });
}

/** Put back the ordinary phrases a keyword was written into. */
export function restoreOrdinaryPhrases(text: string, keywords: string[]): string {
  let out = text;
  for (const keyword of keywords) {
    const [written, readings] = keyword.split('=');
    for (const reading of readings?.split(',') ?? []) {
      for (const phrase of ORDINARY_PHRASES) {
        if (phrase.includes(reading)) out = out.replaceAll(phrase.replace(reading, written), phrase);
      }
    }
  }
  return out;
}
