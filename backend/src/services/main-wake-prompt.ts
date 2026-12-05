/**
 * The workspace news hrdle used to send the main, read back out of the main's
 * transcript. Those prompts stay in a transcript that is still being read, and
 * without this they show as a turn the person wrote, instructions and all.
 *
 * Migration: delete this file, its test, its call in `session-history.ts` and
 * the `news` field on `ConversationMessage` after 2026-12-12.
 */

import { IDENTITY } from '../../../shared/identity';

const NEWS_HEAD = `[${IDENTITY.binaryName}] News from other workspaces, sent automatically:`;

/** The news lines of such a prompt, or null when the text is not one. */
export function readWakeNews(text: string): string | null {
  const body = text.trim();
  if (!body.startsWith(NEWS_HEAD)) return null;
  const lines = body
    .slice(NEWS_HEAD.length)
    .split('\n')
    .filter((l) => l.startsWith('- '));
  return lines.length ? lines.join('\n') : null;
}
