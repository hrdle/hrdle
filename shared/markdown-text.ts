/**
 * Markdown read as words, for a place that shows a line of an agent's answer
 * rather than rendering it: a card in the session list, the glasses.
 */

const PREVIEW_MAX_CHARS = 280;
/** Read before shortening: a long answer is cut first, not stripped whole. */
const PREVIEW_SOURCE_MAX = 4000;

const RULE_LINE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
// One character class rather than a cell repeated: with the bars optional, a
// long run of hyphens could be cut into cells in exponentially many ways.
const TABLE_RULE_LINE = /^[\s|:-]*$/;

/** A horizontal rule, or the line under a table's heading. */
export function isRuleLine(line: string): boolean {
  return RULE_LINE.test(line) || (line.includes('---') && TABLE_RULE_LINE.test(line));
}

/**
 * Markdown read as a sentence. A card's HTML and a code listing are things to
 * look at in the chat, not words for a preview, so a fenced block goes whole.
 */
export function markdownPreview(markdown: string, maxChars: number = PREVIEW_MAX_CHARS): string {
  const source = withoutFences(markdown).slice(0, PREVIEW_SOURCE_MAX);
  const lines = source
    .split('\n')
    .filter((line) => !isRuleLine(line))
    .map((line) => line.replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)/, ''));
  return oneLine(inlinePlain(lines.join('\n')).replace(/\|/g, ' '), maxChars);
}

/** Text kept as written but for its line breaks and its length: a command. */
export function oneLine(text: string, maxChars: number = PREVIEW_MAX_CHARS): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

/**
 * The words of a line, without the marks around them. What is inside a code
 * span is taken as written, so `__init__` and `a*b*c` keep their characters.
 */
export function inlinePlain(text: string): string {
  const code: string[] = [];
  const held = text.replace(/(`+)\s*([\s\S]*?)\s*\1(?!`)/g, (_, _ticks, inner: string) => {
    code.push(inner);
    return `${code.length - 1}`;
  });
  const plain = held
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/<(https?:\/\/[^\s>]+)>/g, '$1')
    .replace(/\*\*(\S(?:[^*]|\*(?!\*))*?)\*\*/g, '$1')
    .replace(/~~(\S[^~]*?)~~/g, '$1')
    // `_` and a single `*` inside a word are part of it: snake_case, 2*3*4.
    .replace(/(?<![A-Za-z0-9_])__(\S[^_]*?)__(?![A-Za-z0-9_])/g, '$1')
    .replace(/(?<![A-Za-z0-9*])\*(\S[^*]*?)\*(?![A-Za-z0-9*])/g, '$1')
    .replace(/(?<![A-Za-z0-9_])_(\S[^_]*?)_(?![A-Za-z0-9_])/g, '$1');
  return withoutCutMarks(plain).replace(/(\d+)/g, (_, i) => code[Number(i)] ?? '');
}

/**
 * The server cuts a long answer at a length, which can fall inside a link or
 * between a pair of marks. The half that is left closes nothing, and only a
 * text that ends in an ellipsis is taken to have been cut.
 */
function withoutCutMarks(text: string): string {
  if (!/(\.\.\.|…)\s*$/.test(text)) return text;
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*$/, '$1…')
    .replace(/!?\[([^\]]*)$/, '$1')
    .replace(/\*\*|`+/g, '');
}

/**
 * A fence opens only at the start of a line, and closes on a line of the same
 * marker at least as long; a run of backticks inside a sentence is inline code.
 */
export function withoutFences(markdown: string): string {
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
