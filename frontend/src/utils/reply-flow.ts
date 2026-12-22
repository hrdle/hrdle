/**
 * How a reply that arrived while its chat was open is let out: its lines one
 * after another, each from left to right, as a terminal prints them.
 *
 * The reply is laid out whole from the start and only what shows of it grows,
 * so a table or a code block never takes another shape on the way, and all of
 * it can be selected, copied and read aloud at once.
 */

/** One line of text as drawn, relative to the reply's own box. */
export interface Band {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

const SHORTEST_MS = 300;
const PER_LINE_MS = 50;
const LONGEST_MS = 1500;

export function flowDuration(lines: number): number {
	return Math.min(LONGEST_MS, SHORTEST_MS + Math.max(0, lines - 1) * PER_LINE_MS);
}

/** Boxes of text gathered into lines: a table's cells side by side are one. */
export function bandsOf(boxes: Band[]): Band[] {
	const bands: Band[] = [];
	for (const box of [...boxes].sort((a, b) => a.top - b.top)) {
		const last = bands[bands.length - 1];
		if (last && box.top < (last.top + last.bottom) / 2) {
			last.bottom = Math.max(last.bottom, box.bottom);
			last.left = Math.min(last.left, box.left);
			last.right = Math.max(last.right, box.right);
		} else bands.push({ ...box });
	}
	return bands;
}

/** How far a reply has come: the lines above `top` whole, the line down to `bottom` as far as `right`. */
export interface Front {
	top: number;
	bottom: number;
	right: number;
}

const lengthOf = (band: Band) => Math.max(1, band.right - band.left);
const wholeOf = (bands: Band[]) => bands.reduce((sum, band) => sum + lengthOf(band), 0);

/** The `part` that keeps as much out when lines were measured again, some of them new. */
export function partAfter(part: number, before: Band[], now: Band[]): number {
	return Math.min(1, (part * wholeOf(before)) / wholeOf(now));
}

/** Where the front is once `part` (0 to 1) of the lines' whole length is out. */
export function frontAt(bands: Band[], part: number): Front {
	const lengths = bands.map(lengthOf);
	let left = Math.min(1, Math.max(0, part)) * wholeOf(bands);
	let i = 0;
	while (i < bands.length - 1 && left > lengths[i]) {
		left -= lengths[i];
		i++;
	}
	const { top, bottom, left: from } = bands[i];
	return { top, bottom, right: from + left };
}

/** The last thing the agent said, as the chat draws it. */
export interface Reply {
	/** Absent for an agent whose messages carry none. */
	id?: string;
	words: string;
}

/**
 * Whether `now` is something said after `before`, in a conversation whose
 * messages are `ids`. A reply can go on in the message it began in.
 */
export function saidSince(before: Reply | null, now: Reply | null, ids: (string | undefined)[]): boolean {
	if (!now) return false;
	if (!before) return true;
	if (now.id !== undefined && now.id === before.id) return now.words !== before.words;
	// The transcript was wound back: what is last now is older.
	if (before.id !== undefined && !ids.includes(before.id)) return false;
	return now.id !== before.id || now.words !== before.words;
}
