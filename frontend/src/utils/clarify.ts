/**
 * The `clarify` tool's own shape, read out of its JSON.
 *
 * Without this the conversation prints the call as it arrives - a `questions`
 * array rendered as JSON, and the result's `responses` the same way - which is
 * the one thing a reader cannot use. The tool's schema is fixed (`tools/clarify_tool.py`
 * in Hermes), so the question and its choices can be shown as what they are.
 *
 * The input is read by shape, but the call is only handed here once its tool
 * name is known (`isClarifyCall`). Shape alone is not enough: Claude Code's
 * `AskUserQuestion` carries a `questions` array too, with `options` where this
 * has `choices` - and reading it here would drop every choice it offered.
 */

/**
 * Whether a tool call's input is the one this module reads: Hermes's `clarify`,
 * and Antigravity CLI's `ask_question`, which the server rewrites into its shape.
 */
export function isClarifyCall(name: string | undefined): boolean {
  return name === 'clarify' || name === 'ask_question';
}


export interface ClarifyQuestion {
  question: string;
  choices: string[];
  multiSelect: boolean;
}

export function parseClarifyInput(input: Record<string, unknown>): ClarifyQuestion[] | null {
  const list = input.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const questions: ClarifyQuestion[] = [];
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) return null;
    const entry = raw as Record<string, unknown>;
    const question = typeof entry.question === 'string' ? entry.question.trim() : '';
    if (!question) return null;
    questions.push({
      question,
      choices: Array.isArray(entry.choices)
        ? entry.choices.filter((c): c is string => typeof c === 'string')
        : [],
      multiSelect: entry.multi_select === true,
    });
  }
  return questions;
}

export interface ClarifyResponse {
  question: string;
  /** `answered` | `skipped` | `unanswered`. */
  status: string;
  /** The words chosen, or null when nothing was. A multi-select is joined. */
  answer: string | null;
}

export interface ClarifyOutcome {
  responses: ClarifyResponse[];
  outcome: string;
}

export function parseClarifyResult(output: string): ClarifyOutcome | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const result = parsed as Record<string, unknown>;
  if (!Array.isArray(result.responses)) return null;
  const responses: ClarifyResponse[] = [];
  for (const raw of result.responses) {
    if (typeof raw !== 'object' || raw === null) return null;
    const entry = raw as Record<string, unknown>;
    const value = entry.user_response;
    responses.push({
      question: typeof entry.question === 'string' ? entry.question : '',
      status: typeof entry.status === 'string' ? entry.status : '',
      answer: Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string').join(', ')
        : typeof value === 'string' && value.trim()
          ? value
          : null,
    });
  }
  return { responses, outcome: typeof result.outcome === 'string' ? result.outcome : '' };
}
