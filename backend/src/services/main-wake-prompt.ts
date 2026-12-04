/**
 * The words of a wake: what the main is sent, and how that prompt is read back
 * out of its transcript. Kept apart from the waker so the conversation reader
 * can recognise one without pulling in the herdr client.
 */

import { IDENTITY } from '../../../shared/identity';
import type { WakeItem, WakeKind } from './main-wake';

export const MAX_ITEMS = 10;

const NEWS_HEAD = `[${IDENTITY.binaryName}] News from other workspaces, sent automatically:`;
const GREETING_HEAD = `[${IDENTITY.binaryName}] First start in this folder, sent automatically:`;

export function composeGreeting(text: string): string {
  return `${GREETING_HEAD}\n${text}`;
}

/**
 * The prompt that asked a new main to introduce itself. The chat leaves it
 * out: the person did not write it, and the reply is what they are meant to
 * see first.
 */
export function isGreeting(text: string): boolean {
  return text.trim().startsWith(GREETING_HEAD);
}

const KIND_TEXT: Record<WakeKind, string> = {
  blocked: 'is waiting for an answer',
  done: 'marked its task done',
  interrupted: 'marked its task interrupted',
};

/**
 * The link the app opens a workspace from. Spelled out in the prompt itself:
 * the main reads its rules when it starts, so a rule added since has not
 * reached a main that has been running for days.
 */
export function workspaceLink(workspaceId: string): string {
  return `/?workspace=${encodeURIComponent(workspaceId)}`;
}

export function composeWakePrompt(items: WakeItem[]): string {
  const shown = items.slice(0, MAX_ITEMS);
  // A bracket in a label would end the link text early.
  const lines = shown.map(
    (i) => `- [${i.label.replace(/[[\]]/g, '')}](${workspaceLink(i.workspaceId)}): ${KIND_TEXT[i.kind]}`,
  );
  if (items.length > shown.length) lines.push(`- and ${items.length - shown.length} more`);
  return [
    NEWS_HEAD,
    ...lines,
    '',
    'Read what you need (`herdr pane read`), then tell me in a line or two what I need to know or decide. ' +
      'Mention each workspace as a Markdown link written exactly as above, so a tap opens it. If nothing needs me, say so in one line.',
  ].join('\n');
}

/**
 * The news lines of a wake prompt found in the main's transcript, or null when
 * the text is not one. The person did not write it, so the chat shows the news
 * as a notice rather than as their own turn, and leaves out the instructions
 * that were meant for the main.
 */
export function readWakeNews(text: string): string | null {
  const body = text.trim();
  if (!body.startsWith(NEWS_HEAD)) return null;
  const lines = body
    .slice(NEWS_HEAD.length)
    .split('\n')
    .filter((l) => l.startsWith('- '));
  return lines.length ? lines.join('\n') : null;
}
