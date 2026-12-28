/**
 * A flick key's five characters in the order [center, left, up, right, down].
 * An empty string is a direction the key does not have.
 */
export type FlickKey = readonly [string, string, string, string, string];

/** Not characters: keys whose center is one of these do something instead. Their flicks, where they have any, type. */
export const DAKUTEN_KEY = "゛゜小";
export const CASE_KEY = "a/A";

export const KANA_LAYOUT: readonly FlickKey[] = [
	["あ", "い", "う", "え", "お"],
	["か", "き", "く", "け", "こ"],
	["さ", "し", "す", "せ", "そ"],
	["た", "ち", "つ", "て", "と"],
	["な", "に", "ぬ", "ね", "の"],
	["は", "ひ", "ふ", "へ", "ほ"],
	["ま", "み", "む", "め", "も"],
	["や", "（", "ゆ", "）", "よ"],
	["ら", "り", "る", "れ", "ろ"],
	[DAKUTEN_KEY, "", "", "", ""],
	["わ", "を", "ん", "ー", "〜"],
	["、", "。", "？", "！", "…"],
];

export const ALPHA_LAYOUT: readonly FlickKey[] = [
	["@", "#", "_", "&", "1"],
	["a", "b", "c", ":", "2"],
	["d", "e", "f", ";", "3"],
	["g", "h", "i", "$", "4"],
	["j", "k", "l", "<", "5"],
	["m", "n", "o", ">", "6"],
	["p", "q", "r", "s", "7"],
	["t", "u", "v", "^", "8"],
	["w", "x", "y", "z", "9"],
	[CASE_KEY, "[", "{", "]", "}"],
	["'", '"', "(", ")", "0"],
	[".", ",", "?", "!", "-"],
];

/** The two keys at the left edge that type a character of their own, with what a shell needs around it. */
export const SLASH_KEY: FlickKey = ["/", "\\", "|", "~", "`"];
export const DASH_KEY: FlickKey = ["-", "+", "=", "*", "%"];

/**
 * What the dakuten key steps a kana through, in order. Small kana ride on the
 * same key because a 12-key layout has no room for a separate one.
 */
const DAKUTEN_CYCLES = [
	"かが",
	"きぎ",
	"くぐ",
	"けげ",
	"こご",
	"さざ",
	"しじ",
	"すず",
	"せぜ",
	"そぞ",
	"ただ",
	"ちぢ",
	"つっづ",
	"てで",
	"とど",
	"はばぱ",
	"ひびぴ",
	"ふぶぷ",
	"へべぺ",
	"ほぼぽ",
	"あぁ",
	"いぃ",
	"うぅゔ",
	"えぇ",
	"おぉ",
	"やゃ",
	"ゆゅ",
	"よょ",
	"わゎ",
];

/** The next form of `c` on the dakuten key, or null when it has none. */
export function nextDakuten(c: string): string | null {
	for (const cycle of DAKUTEN_CYCLES) {
		const chars = [...cycle];
		const i = chars.indexOf(c);
		if (i >= 0) return chars[(i + 1) % chars.length];
	}
	return null;
}

/** The kana the dakuten key goes through to reach `c`, from the one on a key to `c` itself. */
export function dakutenPresses(c: string): readonly string[] {
	const cycle = [...(DAKUTEN_CYCLES.find((forms) => forms.includes(c)) ?? c)];
	return cycle.slice(0, cycle.indexOf(c) + 1);
}

export type KanaMark = "dakuten" | "handakuten" | "small";

const MARKED: Record<KanaMark, string> = {
	dakuten: "がぎぐげござじずぜぞだぢづでどばびぶべぼゔ",
	handakuten: "ぱぴぷぺぽ",
	small: "っぁぃぅぇぉゃゅょゎ",
};

/** `c` with that mark, whatever mark it has now, or null when there is no such kana or it has it already. */
export function markKana(c: string, mark: KanaMark): string | null {
	const cycle = DAKUTEN_CYCLES.find((forms) => forms.includes(c));
	const marked = [...(cycle ?? "")].find((form) => MARKED[mark].includes(form));
	return marked && marked !== c ? marked : null;
}

export { toKatakana } from "../../../shared/kana-kanji";

/** Characters that are held as a reading to convert rather than inserted. */
export function isReading(c: string): boolean {
	return /^[\u3041-\u3096ー]$/.test(c);
}

/** How far a finger must travel before a press counts as a flick, in px. */
export const FLICK_THRESHOLD = 18;

/**
 * The same, downwards, for a press that starts with little glass left under
 * it. Still more than the 6 to 10px a finger wanders in a tap.
 */
export const SHORT_DOWN_THRESHOLD = 12;

/** This much from where a press starts to the screen's edge, in px, is little: the lower part of the bottom row's keys. */
const LITTLE_ROOM = 36;

export function downThreshold(startY: number, screenHeight: number): number {
	return screenHeight - startY < LITTLE_ROOM ? SHORT_DOWN_THRESHOLD : FLICK_THRESHOLD;
}

/** Whether a key is in the bottom row at the bottom of the screen, by its lower edge. The row above is over 56px away. */
export function atScreenBottom(keyBottom: number, screenHeight: number): boolean {
	return screenHeight - keyBottom < 32;
}

/**
 * Which of a key's five slots a finger travel of (dx, dy) lands on: 0 for a
 * tap, then left, up, right, down. The longer axis wins, so a diagonal goes
 * where it mostly went.
 */
export function flickDirection(dx: number, dy: number, down = FLICK_THRESHOLD): 0 | 1 | 2 | 3 | 4 {
	if (dy >= down && dy >= Math.abs(dx)) return 4;
	if (Math.hypot(dx, dy) < FLICK_THRESHOLD) return 0;
	if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 1 : 3;
	return dy < 0 ? 2 : 4;
}

/** A slot of a key: 0 to 4 as in `FlickKey`, then up-left, up-right, down-right, down-left. */
export type FlickSlot = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** The mark each diagonal puts on a kana key, in slot order from 5. Up-left is left free. */
const DIAGONAL_MARKS: readonly (KanaMark | null)[] = [null, "handakuten", "dakuten", "small"];

/**
 * A kana key's nine slots, its diagonals included. A diagonal types the first
 * of the key's kana that can carry its mark, so down-left on the ta key is the
 * small tsu; one that none of them can carry is empty.
 */
export function withDiagonals(key: FlickKey): readonly string[] {
	const marked = (mark: KanaMark | null) => {
		for (const c of mark ? key : []) {
			const found = markKana(c, mark as KanaMark);
			if (found) return found;
		}
		return "";
	};
	return [...key, ...DIAGONAL_MARKS.map(marked)];
}

/** How far a finger must travel before its flick can be a diagonal, in px. A shorter one is one of the four. */
export const DIAGONAL_THRESHOLD = 34;

/**
 * How even the two axes must be for a diagonal: within 18 degrees of it. Less
 * than an equal share of the circle, because the four directions are what a
 * thumb makes most, and seldom straight.
 */
const DIAGONAL_EVENNESS = Math.tan((27 * Math.PI) / 180);

/** `flickDirection`, and a diagonal where the key has a character on it. */
export function flickSlot(dx: number, dy: number, down: number, chars: readonly string[] = []): FlickSlot {
	const [x, y] = [Math.abs(dx), Math.abs(dy)];
	if (Math.hypot(dx, dy) >= DIAGONAL_THRESHOLD && Math.min(x, y) > Math.max(x, y) * DIAGONAL_EVENNESS) {
		const slot = dy < 0 ? (dx < 0 ? 5 : 6) : dx > 0 ? 7 : 8;
		if (chars[slot]) return slot;
	}
	return flickDirection(dx, dy, down);
}

/**
 * How far up is a flick on a key of kana or letters, in px. Reaching up is the
 * shortest travel a thumb makes, and still more than it wanders in a tap.
 */
export const UP_THRESHOLD = 12;

/** A flick made is let go of only this near to where it began, in px: a quick thumb is on its way back before it lifts. */
export const HOLD_PX = 9;

/** `flickSlot` for a key of kana or letters; `now` is the slot the finger is on. */
export function textSlot(dx: number, dy: number, down: number, chars: readonly string[], now: FlickSlot): FlickSlot {
	const slot = flickSlot(dx, dy, down, chars);
	if (slot) return slot;
	if (-dy >= UP_THRESHOLD && -dy > Math.abs(dx) * 1.5) return 2;
	const along = [0, -dx, -dy, dx, dy][now] ?? 0;
	return along >= HOLD_PX ? now : 0;
}

/** Whether a flick to `slot` goes towards the bottom of the screen. */
export function goesDown(slot: FlickSlot): boolean {
	return slot === 4 || slot === 7 || slot === 8;
}
