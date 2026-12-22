import type { ConversationMessage, ConversationPart } from '../../../shared/types';
import type { AgentHistoryProvider } from './agent-providers';
import { type TranscriptPages, transcriptPages } from './transcript-pages';

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

const hashOf = (messages: ConversationMessage[]) => `h${Bun.hash(JSON.stringify(messages)).toString(16)}`;

/**
 * A thread agent's conversation as the chat asks for it: its end, then what
 * changed since (`since`), and the page above (`before`).
 *
 * An agent whose transcript is not one file appended to (OpenCode, Hermes,
 * Antigravity) is read whole each time, as its rows change in place; asking
 * again then sends it whole, or nothing when it is the same.
 */
export async function conversationPart(
  provider: AgentHistoryProvider,
  conversationId: string,
  { since, before, cursor }: { since?: string; before?: string; cursor?: string },
  pages: TranscriptPages = transcriptPages,
): Promise<ConversationPart> {
  const withCwd = async <T extends object>(part: T) => {
    const cwd = await provider.getConversationCwd?.(conversationId);
    return cwd ? { ...part, cwd } : part;
  };
  const source = await provider.getTranscript?.(conversationId);
  if (source) {
    const read = async () => {
      if (before) return { cursor: cursor ?? '', ...(await pages.older(source, cursor ?? '', Number(before))) };
      if (!since) return await withCwd({ reset: true as const, ...(await pages.open(source)) });
      const change = await pages.changesSince(source, since);
      return 'reset' in change ? await withCwd(change) : change;
    };
    try {
      return await read().catch((err) => {
        if (isMissing(err)) throw err;
        console.error(`[conversation] could not read ${source.path} on, reading it again:`, err);
        return read();
      });
    } catch (err) {
      // Not written yet, or gone: read as any other conversation is.
      if (!isMissing(err)) console.error(`[conversation] could not read the end of ${source.path}:`, err);
    }
  }
  if (before) return { cursor: cursor ?? '', stale: true };
  const messages = await provider.getConversation(conversationId);
  const now = hashOf(messages);
  if (now === since) return { cursor: now, unchanged: true };
  return withCwd({ reset: true as const, cursor: now, messages });
}
