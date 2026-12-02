import type { StructuredQuestion } from './pane-question';

/**
 * What changed between the question a caller answered and the one on the pane.
 *
 * An answer is refused when its questionId no longer matches a fresh read, and
 * from a phone that has happened twice in a row on a Claude permission prompt
 * read one second apart: something in that prompt changes between reads, and
 * the refusal alone does not say what. So the recent reads served for each pane
 * are kept by id, and a refusal logs the fields that differ, and for the detail
 * only the lines that differ, cut short: the detail is a command, and the log
 * is not where it should be kept whole.
 */

const KEEP_PER_PANE = 8;
const MAX_LINES = 10;
const MAX_LINE_CHARS = 160;

const served = new Map<string, Map<string, StructuredQuestion>>();

export function rememberServedQuestion(paneKey: string, question: StructuredQuestion): void {
  let reads = served.get(paneKey);
  if (!reads) {
    reads = new Map();
    served.set(paneKey, reads);
  }
  reads.delete(question.questionId);
  reads.set(question.questionId, question);
  while (reads.size > KEEP_PER_PANE) {
    const oldest = reads.keys().next().value;
    if (oldest === undefined) break;
    reads.delete(oldest);
  }
}

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}...` : line;
}

/** Lines of `a` that `b` does not have, as many times as `a` has more of them. */
function onlyIn(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const line of b) left.set(line, (left.get(line) ?? 0) + 1);
  const out: string[] = [];
  for (const line of a) {
    const n = left.get(line) ?? 0;
    if (n > 0) left.set(line, n - 1);
    else out.push(line);
  }
  return out;
}

export function describeQuestionChange(before: StructuredQuestion, now: StructuredQuestion): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (before.title !== now.title) out.push(`title: ${JSON.stringify(before.title)} -> ${JSON.stringify(now.title)}`);
  if (before.question !== now.question) out.push(`question: ${JSON.stringify(before.question)} -> ${JSON.stringify(now.question)}`);
  if (before.multiSelect !== now.multiSelect) out.push(`multiSelect: ${before.multiSelect} -> ${now.multiSelect}`);
  const labels = (q: StructuredQuestion) => q.options.map((o) => o.label);
  if (!same(labels(before), labels(now))) {
    out.push(`options: ${JSON.stringify(labels(before).map(clip))} -> ${JSON.stringify(labels(now).map(clip))}`);
  }
  const lines = (q: StructuredQuestion) => (q.detail ?? '').split('\n');
  const gone = onlyIn(lines(before), lines(now));
  const added = onlyIn(lines(now), lines(before));
  if (gone.length || added.length) {
    out.push(`detail: ${lines(before).length} -> ${lines(now).length} lines`);
    for (const line of gone.slice(0, MAX_LINES)) out.push(`  - ${clip(line)}`);
    for (const line of added.slice(0, MAX_LINES)) out.push(`  + ${clip(line)}`);
  }
  if (out.length === 0) out.push('no field differs: the id is built from something not compared here');
  return out;
}

/** The log lines for a refused answer, or why there is nothing to compare. */
export function explainMismatch(paneKey: string, sentId: string, now: StructuredQuestion): string[] {
  const before = served.get(paneKey)?.get(sentId);
  const head = `answer refused on ${paneKey}: questionId ${sentId} -> ${now.questionId} (${now.kind ?? 'question'})`;
  if (!before) return [head, 'the answered question was not served by this server recently'];
  return [head, ...describeQuestionChange(before, now)];
}

/** For tests. */
export function resetServedQuestions(): void {
  served.clear();
}
