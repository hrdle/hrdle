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

import { locateSessionFile } from '../utils/locate-session-file';
import { readLastLines } from '../utils/read-last-lines';

const TAIL_LINES = 200;
/** A ceiling for the push, not a layout rule: the card clamps to two lines. */
const MAX_CHARS = 280;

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
 * Markdown read as a sentence. A card's HTML and a code listing are things to
 * look at in the chat, not words for a preview, so a fenced block goes whole.
 */
export function replyPreview(markdown: string, maxChars: number = MAX_CHARS): string {
  const plain = inlinePlain(withoutFences(markdown))
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > maxChars ? `${plain.slice(0, maxChars - 1)}…` : plain;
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
    .filter((line) => !/^\s*(\|?\s*:?-{3,}:?\s*)+\|?\s*$/.test(line) && !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line))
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

function inlinePlain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(`+)\s*([\s\S]*?)\s*\1(?!`)/g, '$2')
    .replace(/(\*\*|__|\*|_)(\S[^*_]*?)\1/g, '$2');
}

/**
 * A fence opens only at the start of a line, and closes on a line of the same
 * marker at least as long; a run of backticks inside a sentence is inline code.
 */
function withoutFences(markdown: string): string {
  const out: string[] = [];
  let open: string | null = null;
  for (const line of markdown.split('\n')) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open === null) {
      if (marker) open = marker;
      else out.push(line);
    } else if (marker && marker[0] === open[0] && marker.length >= open.length && line.trim() === marker) {
      open = null;
    }
  }
  return out.join('\n');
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
  format: (markdown: string) => string = replyPreview,
): Promise<MainReply | undefined> {
  const path = await locateSessionFile(sessionId, projectsDir);
  if (!path) return undefined;
  const lines = (await readLastLines(path, TAIL_LINES)).split('\n');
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
