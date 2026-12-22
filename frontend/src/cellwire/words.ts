/** What ends a word besides a space, as xterm.js's `wordSeparator` has it. */
const SEPARATORS = " ()[]{}',\"`";

/** An empty string is the right half of a wide character, which belongs to it. */
const ends = (text: string) => text !== "" && SEPARATORS.includes(text);

/**
 * The word a double click at column `x` takes, as xterm.js takes it: a run of
 * spaces for a space, else what lies between two separators. `end` is the
 * column after it.
 */
export function wordAt(cols: number, x: number, textAt: (x: number) => string): { start: number; end: number } {
	const blank = textAt(x) === " ";
	const goesOn = (i: number) => (blank ? textAt(i) === " " : !ends(textAt(i)));
	let start = x;
	let end = x + 1;
	while (start > 0 && goesOn(start - 1)) start--;
	while (end < cols && goesOn(end)) end++;
	return { start, end };
}
