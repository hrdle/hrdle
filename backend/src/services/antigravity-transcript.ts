/**
 * Antigravity CLI's transcript, `brain/<id>/.system_generated/logs/transcript.jsonl`:
 * one line for each step of the conversation, written once the step is over. It
 * is only ever added to, so a conversation that was rewound carries on with a
 * step number it has used before, and everything from there on was taken back.
 *
 * A tool's result names no call. A response with calls in it is step n, and its
 * results are steps n+1, n+2, ... in the order of the calls.
 */
export interface AntigravityStep {
  step_index: number;
  /** `USER_EXPLICIT`, `MODEL`, `SYSTEM` */
  source?: string;
  /** `USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC` (a result), `SYSTEM_MESSAGE`, `CHECKPOINT` */
  type?: string;
  /** `DONE`, `ERROR`, `CANCELED`, `INVALID`, or `RUNNING` for a command left in the background */
  status?: string;
  created_at?: string;
  content?: string;
  thinking?: string;
  error?: string;
  exit_code?: number;
  /** Every argument is a JSON text of its own: `{"CommandLine": "\"ls\""}`. */
  tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
  media?: Array<{ mime_type?: string; uri?: string }>;
  model?: string;
  /** Without the cached ones. */
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
}

export function parseStep(line: string): AntigravityStep | undefined {
  if (!line.trim()) return undefined;
  try {
    const step = JSON.parse(line) as AntigravityStep;
    return typeof step?.step_index === 'number' ? step : undefined;
  } catch {
    return undefined;
  }
}

/** The conversation as it stands: what a rewind took back is not in it. */
export function readSteps(text: string): AntigravityStep[] {
  const steps: AntigravityStep[] = [];
  for (const line of text.split('\n')) {
    const step = parseStep(line);
    if (!step) continue;
    // Only a prompt continues a rewound conversation; the results of parallel
    // calls may well be written out of order.
    if (step.type === 'USER_INPUT') {
      while (steps.length > 0 && steps.at(-1)!.step_index >= step.step_index) steps.pop();
    }
    steps.push(step);
  }
  return steps;
}

/** The person's words, out of what Antigravity wraps around them for the model. */
export function promptText(step: AntigravityStep): string {
  const content = step.content ?? '';
  const open = '<USER_REQUEST>\n';
  if (!content.startsWith(open)) return content.trim();
  const rest = content.slice(open.length);
  // The words themselves may hold the tag; the sections after it are agy's own.
  const end = /\n<\/USER_REQUEST>(?=\s*$|\n<[A-Z_]+>\n)/.exec(rest);
  return (end ? rest.slice(0, end.index) : rest).trim();
}

/** The answer that ended a turn. Text beside a tool call is narration on the way to it. */
export function finalAnswer(step: AntigravityStep): string | undefined {
  if (step.type !== 'PLANNER_RESPONSE' || step.status !== 'DONE' || step.tool_calls?.length) return undefined;
  return step.content?.trim() || undefined;
}

export function toolInput(args: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args ?? {}).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value];
      try {
        return [key, JSON.parse(value)];
      } catch {
        return [key, value];
      }
    }),
  );
}

/** What a tool answered, without the times Antigravity heads it with. */
export function toolOutput(step: AntigravityStep): string {
  const output = (step.content ?? '').replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n?)?(?:Duration: [^\n]*\n?)?/, '');
  return output.trim() ? output : (step.error ?? '');
}

export function isoOf(step: AntigravityStep): string | undefined {
  return step.created_at && !Number.isNaN(Date.parse(step.created_at)) ? step.created_at : undefined;
}

const decoder = new TextDecoder();

/** The first field `number` of a protobuf message that has a length. */
function field(message: Uint8Array, number: number): Uint8Array | undefined {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; at < message.length; shift += 7) {
      const byte = message[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    return value;
  };
  while (at < message.length) {
    const key = varint();
    const wire = key & 7;
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const length = varint();
      const value = message.subarray(at, at + length);
      if (Math.floor(key / 8) === number) return value;
      at += length;
    } else return undefined;
  }
  return undefined;
}

/**
 * The step type of a turn that failed before it got an answer. The transcript
 * has only a gap where it was; the conversation's database says why.
 */
export const ERROR_STEP_TYPE = 17;

export function errorStepText(payload: Uint8Array): string | undefined {
  const error = field(payload, 24);
  const detail = error && field(error, 3);
  const text = detail && (field(detail, 2) ?? field(detail, 1));
  return (text && decoder.decode(text).trim()) || undefined;
}
