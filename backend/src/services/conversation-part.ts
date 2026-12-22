import type { ConversationMessage, ConversationPart } from '../../../shared/types';
import type { AgentHistoryProvider } from './agent-providers';
import { type TranscriptPages, transcriptPages } from './transcript-pages';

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
    try {
      if (before) return { cursor: cursor ?? '', ...(await pages.older(source, cursor ?? '', Number(before))) };
      if (!since) return await withCwd({ reset: true as const, ...(await pages.open(source)) });
      const change = await pages.changesSince(source, since);
      return 'reset' in change ? await withCwd(change) : change;
    } catch {
      // Not written yet, or gone: read as any other conversation is.
    }
  }
  if (before) return { cursor: cursor ?? '', stale: true };
  const messages = await provider.getConversation(conversationId);
  const now = hashOf(messages);
  if (now === since) return { cursor: now, unchanged: true };
  return withCwd({ reset: true as const, cursor: now, messages });
}
