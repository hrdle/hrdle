import type { ConversationMessage, ToolResultImage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { externalizeImages } from './conversation-images';
import { type GeminiSessionInfo, GeminiSessionStore } from './gemini';
import { attachedImage, splitAttachedImages } from './gemini-images';
import {
  errorText,
  type GeminiMessage,
  type GeminiToolCall,
  partsImages,
  partsText,
  promptText,
  replayGemini,
} from './gemini-transcript';

/** The picture a prompt carried, given the path it named. */
export type AttachedResolver = (path: string) => ToolResultImage | undefined;

interface AskedQuestion {
  question?: string;
  type?: string;
  multiSelect?: boolean;
  options?: Array<{ label?: string }>;
}

function askedQuestions(call: GeminiToolCall): AskedQuestion[] {
  return Array.isArray(call.args?.questions) ? (call.args.questions as AskedQuestion[]) : [];
}

/** `ask_user` in the shape the viewer's question card reads. */
function askInput(call: GeminiToolCall): Record<string, unknown> {
  return {
    questions: askedQuestions(call).map((q) => ({
      question: q.question ?? '',
      choices: q.type === 'yesno' ? ['Yes', 'No'] : (q.options ?? []).map((o) => o.label ?? '').filter(Boolean),
      multi_select: q.multiSelect === true,
    })),
  };
}

/** Its answers are keyed by the question's place in the call. */
function askOutput(call: GeminiToolCall, output: string): string {
  try {
    const { answers } = JSON.parse(output) as { answers?: Record<string, unknown> };
    if (!answers) return output;
    return JSON.stringify({
      responses: askedQuestions(call).map((q, i) => ({
        question: q.question ?? '',
        status: typeof answers[i] === 'string' ? 'answered' : 'unanswered',
        user_response: answers[i] ?? null,
      })),
    });
  } catch {
    return output;
  }
}

/** A command's output comes wrapped for the model, with the process group it ran in. */
function commandOutput(output: string): string {
  const inner = /^<untrusted_context>\n([\s\S]*?)\n?<\/untrusted_context>\s*$/.exec(output)?.[1];
  if (inner === undefined) return output;
  const text = inner.replace(/\n?Process Group PGID: \d+\s*$/, '').replace(/^Output: /, '');
  return text === '(empty)' ? '' : text;
}

function toolResult(call: GeminiToolCall): ToolResultInfo | undefined {
  // An updated result carries every response of the turn.
  const responses = (call.result ?? []).map((p) => p?.functionResponse).filter((r) => r !== undefined);
  const response = responses.find((r) => r.id === call.id) ?? (responses.length === 1 ? responses[0] : undefined);
  if (!response) return undefined;
  const error = response.response?.error;
  const raw = error ?? response.response?.output;
  let output = typeof raw === 'string' ? raw : raw === undefined ? '' : JSON.stringify(raw, null, 2);
  if (call.name === 'run_shell_command') output = commandOutput(output);
  if (call.name === 'ask_user' && error === undefined) output = askOutput(call, output);
  const images = partsImages([...(response.parts ?? []), ...(responses.length === 1 ? (call.result ?? []) : [])]);
  return {
    toolUseId: call.id ?? '',
    toolName: call.name,
    output,
    ...(images.length > 0 ? { images } : {}),
    ...(error !== undefined || call.status === 'error' ? { isError: true } : {}),
  };
}

function thinkingOf(message: GeminiMessage): string {
  return (message.thoughts ?? [])
    .map((t) => [t?.subject && `**${t.subject}**`, t?.description].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * A Gemini CLI transcript as the conversation viewer draws it. A tool's result
 * is on its call, and becomes the user turn the viewer pairs by `toolUseId`;
 * the user message that repeats it to the model is left out, as are the notes
 * (`info`) Gemini prints for its own screen.
 */
export function parseGeminiSession(text: string, resolveAttached: AttachedResolver = () => undefined): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  for (const message of replayGemini(text).messages) {
    const { timestamp } = message;
    if (message.type === 'user') {
      if (message.summary) {
        messages.push({ role: 'user', content: partsText(message.content), summary: true, timestamp });
        continue;
      }
      const prompt = promptText(message);
      if (prompt === undefined) continue;
      const { paths, text: content } = splitAttachedImages(prompt);
      const images = [
        ...paths.map(resolveAttached).filter((image) => image !== undefined),
        ...partsImages(Array.isArray(message.content) ? message.content : []),
      ];
      messages.push({ role: 'user', content, timestamp, ...(images.length > 0 ? { images } : {}) });
    } else if (message.type === 'error') {
      messages.push({ role: 'assistant', content: `Error: ${errorText(message)}`, timestamp });
    } else if (message.type === 'gemini') {
      const calls = (message.toolCalls ?? []).filter((c) => typeof c?.id === 'string' && typeof c.name === 'string');
      const toolUse: ToolUseInfo[] = calls.map((c) => ({
        id: c.id!,
        name: c.name!,
        input: c.name === 'ask_user' ? askInput(c) : (c.args ?? {}),
      }));
      const content = partsText(message.content);
      const thinking = thinkingOf(message);
      if (!content && !thinking && toolUse.length === 0) continue;
      messages.push({
        role: 'assistant',
        content,
        timestamp,
        ...(thinking ? { thinking } : {}),
        ...(toolUse.length > 0 ? { toolUse } : {}),
      });
      const results = calls.map(toolResult).filter((r) => r !== undefined);
      if (results.length > 0) messages.push({ role: 'user', content: '', timestamp, toolResult: results });
    }
  }
  return messages;
}

/** Reads Gemini CLI's session history from the transcripts it keeps per project. */
export class GeminiHistoryService extends ListedHistoryProvider<GeminiSessionInfo> {
  constructor(
    private readonly store = new GeminiSessionStore(),
    private readonly imagesDir?: string,
  ) {
    super('gemini');
  }

  /** Not one never spoken to, nor one Gemini cannot resume: neither is anything to come back to. */
  protected async listSessions(): Promise<GeminiSessionInfo[]> {
    return (await this.store.listSessions()).filter((s) => !s.headless && (s.firstPrompt || s.title));
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    const session = await this.store.findSession(sessionId);
    if (!session) return [];
    try {
      return externalizeImages(
        parseGeminiSession(await this.store.readTranscript(session), (path) => attachedImage(path, this.imagesDir)),
        this.imagesDir,
      );
    } catch {
      return [];
    }
  }

  /** Its answers name files relative to the directory it runs in. */
  async getConversationCwd(sessionId: string): Promise<string | undefined> {
    return (await this.store.findSession(sessionId))?.cwd;
  }
}
