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
	["わ", "を", "ん", "ー", ""],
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

export { toKatakana } from "../../../shared/kana-kanji";

/** Characters that are held as a reading to convert rather than inserted. */
export function isReading(c: string): boolean {
	return /^[\u3041-\u3096ー]$/.test(c);
}

/** How far a finger must travel before a press counts as a flick, in px. */
export const FLICK_THRESHOLD = 18;

/**
 * Which of a key's five slots a finger travel of (dx, dy) lands on: 0 for a
 * tap, then left, up, right, down. The longer axis wins, so a diagonal goes
 * where it mostly went.
 */
export function flickDirection(dx: number, dy: number): 0 | 1 | 2 | 3 | 4 {
	if (Math.hypot(dx, dy) < FLICK_THRESHOLD) return 0;
	if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 1 : 3;
	return dy < 0 ? 2 : 4;
}
