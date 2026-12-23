/**
 * The names speech to text is told of, with how each is said. Here because the
 * keyboard offers the same names from the same readings.
 */

/**
 * How the terms are said, and how they should be written.
 *
 * Longest first: `クロードコード` must win over `クロード` or it would be
 * rewritten to `Claudeコード`. Entries are added from observed transcripts,
 * never speculatively - a replacement that never fires is a rule nobody can
 * tell is wrong.
 */
export const SPELLINGS: ReadonlyArray<readonly [spoken: string, written: string]> = [
  ['クロードコード', 'Claude Code'],
  ['ノッシングホン', 'Nothing Phone'],
  ['コーデックス', 'Codex'],
  ['プルリクエスト', 'pull request'],
  ['イッシュー', 'issue'],
  ['ハーダー', 'herdr'],
  ['クロード', 'Claude'],
  ['イシュー', 'issue'],
];

/**
 * A session's own prompt, as terms.
 *
 * Written as a phrase (「音声認識、Groq、ダッシュボード」 or a comma-separated
 * line), and split here rather than sent whole, so the budget can cut it
 * between terms instead of through one — half a word biases nothing.
 */
export function sessionPromptTerms(prompt: string | undefined): string[] {
  if (!prompt) return [];
  return prompt
    .split(/[、,\n]/)
    .map((term) => term.trim())
    .filter(Boolean);
}

/** A vocabulary term: how it is written, and how it is said where that differs. */
export interface VocabularyEntry {
  written: string;
  readings: string[];
}

/**
 * `Hrdle=ハードル` is a term with its reading, `Tailscale=テイルスケール/テールスケール`
 * one with two. A slash, because a comma already ends the term.
 */
export function parseVocabularyEntry(term: string): VocabularyEntry {
  const [written, ...rest] = term.split(/[=＝]/);
  return {
    written: written.trim(),
    readings: rest
      .join('=')
      .split(/[/／]/)
      .map((r) => r.trim())
      .filter(Boolean),
  };
}
