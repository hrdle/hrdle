/**
 * Kana-kanji conversion with zenz (a GPT-2 trained to continue a katakana
 * reading with its written form), shared by the browser's engine and the
 * server's, so the two answer alike and the server can stand in for the other.
 */

export const KANA_KANJI_MODEL = {
  name: 'zenz-v3.1-xsmall',
  author: 'Miwa-Keita',
  license: 'CC-BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  source: 'https://huggingface.co/Miwa-Keita/zenz-v3.1-xsmall-gguf',
  /** Pinned: a different model changes what every word converts to. */
  revision: '5c0c4db8c8cc66a6ef01520475bebd56b41f6236',
  file: 'ggml-model-Q5_K_M.gguf',
  bytes: 20_970_304,
  sha256: '189638370c43292fd54ba5e83854b24887ddd57e8914e19095514e663f60c7f5',
} as const;

export const KANA_KANJI_MODEL_URL = `${KANA_KANJI_MODEL.source}/resolve/${KANA_KANJI_MODEL.revision}/${KANA_KANJI_MODEL.file}`;

/** What the engines load the model with. One thread: see the browser engine. */
export const KANA_KANJI_LOAD = { n_ctx: 512, n_batch: 128, n_gpu_layers: 0, n_threads: 1 } as const;

const INPUT = '\uee00';
const OUTPUT = '\uee01';
const CONTEXT = '\uee02';
const STOP = [INPUT, '</s>'];
/** How much of the text before the caret is given as context, in characters. */
/** How much of the text before the caret the model is shown. */
export const CONTEXT_CHARS = 40;

/**
 * Converted on load: an engine whose answer differs is not trusted. WebGPU on
 * a phone gave wrong text without an error, which is the failure this catches.
 */
export const SELF_TEST = { reading: 'きょうはいいてんきですね', expect: '今日はいい天気ですね' } as const;

export interface CompletionStep {
  token: string;
  logprob: number;
  top_logprobs?: { token: string; logprob: number }[];
}

export interface CompletionRequest {
  prompt: string;
  maxTokens: number;
  /** Ask for this many alternatives per position. */
  logprobs?: number;
}

export interface CompletionResult {
  text: string;
  steps?: CompletionStep[];
}

/** One model call, however the engine makes it. */
export type Complete = (req: CompletionRequest) => Promise<CompletionResult>;

export function toKatakana(s: string): string {
  return s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

export function buildPrompt(reading: string, before: string): string {
  const context = [...before].slice(-CONTEXT_CHARS).join('');
  return `${context ? CONTEXT + context : ''}${INPUT}${toKatakana(reading)}${OUTPUT}`;
}

/**
 * The longest reading converted. Past about a hundred characters the model's
 * output falls apart (repeated or dropped words) and it would still be the
 * first candidate, which Enter commits; a reading this long commits as kana.
 */
export const MAX_READING = 64;

function tooLong(reading: string): boolean {
  return [...reading].length > MAX_READING;
}

function maxTokensFor(reading: string): number {
  return Math.min(128, [...reading].length + 8);
}

function clean(text: string): string {
  return text.split(INPUT)[0].replace('</s>', '').trim();
}

export function stopStrings(): string[] {
  return [...STOP];
}

/** The model's one best conversion of `reading`. */
export async function convertReading(complete: Complete, reading: string, before: string): Promise<string[]> {
  if (tooLong(reading)) return [];
  const { text } = await complete({ prompt: buildPrompt(reading, before), maxTokens: maxTokensFor(reading) });
  const best = clean(text);
  return best ? [best] : [];
}

/** How far below the chosen token an alternative may be and still be offered. */
const BRANCH_GAP = 4.5;
const MAX_BRANCHES = 4;

/**
 * More candidates: the best conversion, then one continuation from each place
 * the model nearly wrote something else (`今日は` hesitating over `京` gives
 * `京は`). Each branch is its own call, so this costs a few times one convert.
 */
export async function moreCandidates(complete: Complete, reading: string, before: string): Promise<string[]> {
  if (tooLong(reading)) return [];
  const prompt = buildPrompt(reading, before);
  const maxTokens = maxTokensFor(reading);
  const first = await complete({ prompt, maxTokens, logprobs: 5 });
  const best = clean(first.text);
  const branches: { prefix: string; alt: string; gap: number }[] = [];
  let prefix = '';
  for (const step of first.steps ?? []) {
    for (const alt of step.top_logprobs ?? []) {
      const gap = step.logprob - alt.logprob;
      if (alt.token === step.token || alt.token.includes(INPUT) || alt.token === '</s>') continue;
      if (gap < BRANCH_GAP) branches.push({ prefix, alt: alt.token, gap });
    }
    prefix += step.token;
  }
  branches.sort((a, b) => a.gap - b.gap);
  const found = [best];
  for (const branch of branches.slice(0, MAX_BRANCHES)) {
    const head = branch.prefix + branch.alt;
    const rest = await complete({ prompt: prompt + head, maxTokens: Math.max(1, maxTokens - [...head].length) });
    found.push(clean(head + rest.text));
  }
  return [...new Set(found.filter(Boolean))];
}

/** Whether an engine answers the self-test as the model should. */
export async function passesSelfTest(complete: Complete): Promise<boolean> {
  const [got] = await convertReading(complete, SELF_TEST.reading, '');
  return got === SELF_TEST.expect;
}
