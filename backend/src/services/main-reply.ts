/**
 * The main's latest reply, as the line its card in the list leads with.
 *
 * The main is someone to talk to, so what it last said is the reason to open
 * it - its last prompt (what other cards show) is the person's own words read
 * back to them. Claude's recap would be the cheaper source, but it is written
 * only after the person has been away, and the main's replies are short and
 * frequent.
 *
 * Read from the tail of the transcript on the sessions push, for one session.
 */

import { inlinePlain, isRuleLine, markdownPreview, withoutFences } from '../../../shared/markdown-text';
import { locateSessionFile } from '../utils/locate-session-file';
import { readLastLines } from '../utils/read-last-lines';

const TAIL_LINES = 200;

export interface MainReply {
  text: string;
  at?: string;
}

interface Entry {
  type?: string;
  timestamp?: string;
  message?: { content?: unknown };
}

/**
 * Markdown as plain text that keeps its lines, for a reader that shows text
 * as it is (Even AI on the glasses). A numbered list is still a list there, so
 * its numbers stay; only the syntax that has no meaning outside a renderer
 * goes.
 */
export function replyPlainText(markdown: string): string {
  return withoutFences(markdown)
    .split('\n')
    .filter((line) => !isRuleLine(line))
    .map((line) => {
      const plain = inlinePlain(line)
        .replace(/^\s{0,3}(#{1,6}\s+|>\s?)/, '')
        .replace(/^(\s*)[*+]\s+/, '$1- ')
        .replace(/[ \t]+/g, ' ')
        .trimEnd();
      const row = /^\s*\|(.*)\|$/.exec(plain)?.[1];
      return row === undefined ? plain : row.split('|').map((cell) => cell.trim()).join('  ');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: string; text: string } => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}

export async function claudeLastReply(
  sessionId: string,
  projectsDir?: string,
  format: (markdown: string) => string = markdownPreview,
): Promise<MainReply | undefined> {
  const path = await locateSessionFile(sessionId, projectsDir);
  return path ? lastReplyIn(path, format) : undefined;
}

/** The newest assistant text in a transcript already located. */
async function lastReplyIn(
  path: string,
  format: (markdown: string) => string,
): Promise<MainReply | undefined> {
  return replyFromLines((await readLastLines(path, TAIL_LINES)).split('\n'), format);
}

/** The same out of lines already read. */
export function replyFromLines(
  lines: string[],
  format: (markdown: string) => string = markdownPreview,
): MainReply | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]?.trim();
    if (!trimmed) continue;
    let entry: Entry;
    try {
      entry = JSON.parse(trimmed) as Entry;
    } catch {
      continue;
    }
    if (entry.type !== 'assistant') continue;
    const text = format(textOf(entry.message?.content));
    if (text) return { text, at: entry.timestamp };
  }
  return undefined;
}
