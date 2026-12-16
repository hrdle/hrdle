import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TMP_PATHS } from '../../../shared/identity';
import type { ConversationMessage, ToolResultImage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { type AntigravitySessionInfo, AntigravitySessionStore } from './antigravity';
import {
  type AntigravityStep,
  isoOf,
  promptText,
  readSteps,
  toolInput,
  toolOutput,
} from './antigravity-transcript';
import { TOOL_IMAGE_PREFIX } from './conversation-images';

type Media = NonNullable<AntigravityStep['media']>[number];
/** A picture in the conversation, given the copy Antigravity keeps of it. */
export type MediaResolver = (media: Media) => ToolResultImage | undefined;

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * Antigravity copies every picture into the conversation's own directory,
 * under a name it uses once. It is served from a copy named by that path,
 * which holds the conversation's id and so cannot be guessed.
 */
export function mediaFromDisk(dir: string = TMP_PATHS.imagesDir): MediaResolver {
  return ({ mime_type, uri }) => {
    const ext = mime_type ? EXTENSIONS[mime_type] : undefined;
    if (!mime_type || !ext || !uri) return undefined;
    const name = new Bun.CryptoHasher('sha256').update(uri).digest('hex').slice(0, 40);
    const filename = `${TOOL_IMAGE_PREFIX}${name}.${ext}`;
    try {
      if (!existsSync(join(dir, filename))) {
        mkdirSync(dir, { recursive: true });
        copyFileSync(uri.startsWith('file://') ? fileURLToPath(uri) : uri, join(dir, filename));
      }
    } catch {
      return undefined;
    }
    return { mediaType: mime_type, filename };
  };
}

function imagesOf(step: AntigravityStep, resolve: MediaResolver): { images?: ToolResultImage[] } {
  const images = (step.media ?? []).map(resolve).filter((image) => image !== undefined);
  return images.length > 0 ? { images } : {};
}

/** Antigravity's names for what the viewer's cards read by the names most agents use. */
const ARGUMENTS: Record<string, string> = {
  Path: 'path',
  CommandLine: 'command',
  Content: 'content',
  toolSummary: 'description',
};
const EDIT_ARGUMENTS: Record<string, string> = { Target: 'old_string', Replacement: 'new_string' };

interface AskedQuestion {
  question?: string;
  options?: string[];
  is_multi_select?: boolean;
}

function askedQuestions(input: Record<string, unknown>): AskedQuestion[] {
  return Array.isArray(input.questions) ? (input.questions as AskedQuestion[]) : [];
}

function cardInput(name: string, input: Record<string, unknown>): Record<string, unknown> {
  if (name === 'ask_question') {
    return {
      questions: askedQuestions(input).map((q) => ({
        question: q?.question ?? '',
        choices: Array.isArray(q?.options) ? q.options : [],
        multi_select: q?.is_multi_select === true,
      })),
    };
  }
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      (name === 'edit_file' ? EDIT_ARGUMENTS[key] : undefined) ?? ARGUMENTS[key] ?? key,
      value,
    ]),
  );
}

/** `A1: Red` for each question, in order; an answer of the person's own may run over several lines. */
function askOutput(call: ToolUseInfo, output: string): string {
  const questions = askedQuestions(call.input);
  const answers: string[] = [];
  for (const line of output.trim().split('\n')) {
    const next = /^A(\d+): ?(.*)$/.exec(line);
    if (next && Number(next[1]) === answers.length + 1) answers.push(next[2]!);
    else if (answers.length > 0) answers[answers.length - 1] += `\n${line}`;
  }
  if (answers.length !== questions.length) return output;
  return JSON.stringify({
    responses: questions.map((q, i) => ({
      question: q.question ?? '',
      status: answers[i] === 'User Skipped' ? 'skipped' : 'answered',
      user_response: answers[i] === 'User Skipped' ? null : answers[i],
    })),
  });
}

/** A command that worked says so ahead of its output. */
const SUCCESS_HEADER = /^Command exited with code 0\.\s*(?:Command output:\n)?/;

function toolResult(step: AntigravityStep, call: ToolUseInfo, resolve: MediaResolver): ToolResultInfo {
  const failed = step.status === 'ERROR' || step.status === 'INVALID' || (step.exit_code ?? 0) !== 0;
  let output = toolOutput(step);
  if (call.name === 'run_command') output = output.replace(SUCCESS_HEADER, '').replace(/\r\n/g, '\n');
  if (call.name === 'ask_question' && !failed) output = askOutput(call, output);
  return { toolUseId: call.id, toolName: call.name, output, ...imagesOf(step, resolve), ...(failed ? { isError: true } : {}) };
}

/**
 * An Antigravity transcript as the conversation viewer draws it. What
 * Antigravity tells the model in the person's place (a subagent that finished,
 * tasks a restart stopped) is not conversation. `errors` are the turns that
 * ended without an answer, by the step they ended on.
 */
export function parseAntigravitySession(
  text: string,
  errors: Map<number, string> = new Map(),
  resolve: MediaResolver = () => undefined,
): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const calls = new Map<number, ToolUseInfo>();
  const failures = [...errors].sort(([a], [b]) => a - b);
  let timestamp: string | undefined;
  const failedBefore = (index: number) => {
    while (failures[0] && failures[0][0] < index) {
      messages.push({ role: 'assistant', content: `Error: ${failures.shift()![1]}`, timestamp });
    }
  };
  for (const step of readSteps(text)) {
    failedBefore(step.step_index);
    timestamp = isoOf(step);
    if (step.type === 'USER_INPUT') {
      messages.push({ role: 'user', content: promptText(step), timestamp, ...imagesOf(step, resolve) });
    } else if (step.type === 'CHECKPOINT' && step.content) {
      messages.push({ role: 'user', content: step.content, summary: true, timestamp });
    } else if (step.type === 'PLANNER_RESPONSE') {
      const toolUse = (step.tool_calls ?? []).map((call, i): ToolUseInfo => {
        const name = call.name ?? '';
        const use = { id: `${step.step_index}-${i}`, name, input: cardInput(name, toolInput(call.args)) };
        calls.set(step.step_index + 1 + i, use);
        return use;
      });
      const thinking = step.thinking?.trim();
      const content = step.content ?? '';
      if (!content && !thinking && toolUse.length === 0) continue;
      messages.push({
        role: 'assistant',
        content,
        timestamp,
        ...(thinking ? { thinking } : {}),
        ...(toolUse.length > 0 ? { toolUse } : {}),
      });
    } else if (step.type === 'GENERIC') {
      const call = calls.get(step.step_index);
      if (call) messages.push({ role: 'user', content: '', timestamp, toolResult: [toolResult(step, call, resolve)] });
    }
  }
  failedBefore(Number.POSITIVE_INFINITY);
  return messages;
}

/** Reads Antigravity CLI's conversation history, from its own list and each conversation's transcript. */
export class AntigravityHistoryService extends ListedHistoryProvider<AntigravitySessionInfo> {
  constructor(
    private readonly store = new AntigravitySessionStore(),
    private readonly imagesDir?: string,
  ) {
    super('antigravity');
  }

  protected listSessions(): Promise<AntigravitySessionInfo[]> {
    return this.store.listSessions();
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    try {
      const text = await this.store.readTranscript(sessionId);
      return parseAntigravitySession(text, this.store.readErrors(sessionId), mediaFromDisk(this.imagesDir));
    } catch {
      return [];
    }
  }

  /** Its answers name files relative to the directory it runs in. */
  async getConversationCwd(sessionId: string): Promise<string | undefined> {
    return (await this.store.findSession(sessionId))?.cwd;
  }
}
