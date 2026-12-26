import { isPair } from "./pairs";
import { isReading, type KanaMark, markKana, nextDakuten, toKatakana } from "./layouts";

export type KeyboardMode = "kana" | "alpha";

/**
 * Why the keyboard is in the mode it is, when it switched on its own: a `/` at
 * the start of a line is a command, an `@` a file. Either ends with the word.
 */
export type AutoSwitch = "slash" | "at" | null;

export interface ComposerState {
	mode: KeyboardMode;
	/** The mode a new line starts in: kana for an agent, letters for a shell. */
	defaultMode: KeyboardMode;
	auto: AutoSwitch;
	/** The mode to return to when an automatic switch ends: whatever was chosen before it. */
	resume: KeyboardMode;
	/** The reading being composed. Lives here, not in the field, until committed. */
	reading: string;
	candidates: string[];
	/** Where the conversion of the reading goes once it arrives; the reading itself holds the place. */
	conversionAt: number;
	/** The candidates whose own reading is longer than what was typed. */
	ahead: readonly Ahead[];
	selected: number;
	upper: boolean;
	/**
	 * What has been typed of a word that letters were reached from kana for, or
	 * null: picking that word goes back to kana.
	 */
	detour: string | null;
	/** Space presses since the reading last changed: the first asks for more. */
	spaces: number;
}

/** A word offered before its reading has been typed out. */
export interface Ahead {
	reading: string;
	word: string;
}

/** What is known of a reading without converting it: from the dictionary, and from what was picked before. */
export interface Suggestions {
	/** Picked so steadily for this reading that it goes before the conversion. */
	lead?: string;
	/** Other words picked for this reading. */
	learned: readonly string[];
	/** Development terms and names read exactly so, and the brackets most asked for. */
	terms: readonly string[];
	ahead: readonly Ahead[];
	/** The dictionary's words of this very reading. */
	same: readonly string[];
	/** The rest of the brackets for かっこ, behind its ordinary words. */
	pairs: readonly string[];
}

/** A reading that became text, or was taken back from it. */
export interface Committed {
	/** What was typed. */
	reading: string;
	/** What went into the field for it. */
	text: string;
	/** Picked by hand, from the band or with Space, rather than the first candidate taken as it was. */
	chosen: boolean;
	/** The word's own reading, where it is longer than what was typed. */
	wordReading?: string;
}

/**
 * What a key press asks of the field and the converter. The composer never
 * touches the DOM, so every rule about what a key does is testable here.
 */
export type Effect =
	/** `pair`: two brackets, with the caret to be put between them. */
	| { type: "insert"; text: string; pair?: true }
	| { type: "delete" }
	/** Take back `text`, which is right before the caret. */
	| { type: "remove"; text: string }
	/** Follows the insert of a committed reading. */
	| ({ type: "committed" } & Committed)
	/** Follows the removal of one that was taken back. */
	| ({ type: "uncommitted" } & Committed)
	| { type: "submit" }
	/** Convert the current reading. */
	| { type: "convert"; reading: string }
	/** Look for more candidates for the current reading. */
	| { type: "more"; reading: string };

export interface Step {
	state: ComposerState;
	effects: Effect[];
}

/** What the composer needs to know of the field: the text before the caret. */
export interface FieldContext {
	beforeCaret: string;
}

export function initialState(defaultMode: KeyboardMode): ComposerState {
	return {
		mode: defaultMode,
		defaultMode,
		auto: null,
		resume: defaultMode,
		reading: "",
		candidates: [],
		conversionAt: 0,
		ahead: [],
		selected: 0,
		upper: false,
		detour: null,
		spaces: 0,
	};
}

/** The candidates a reading has before any converter answers. */
export function plainCandidates(reading: string): string[] {
	return unique([reading, toKatakana(reading)]);
}

function unique(list: string[]): string[] {
	return [...new Set(list.filter(Boolean))];
}

function atLineStart(beforeCaret: string): boolean {
	return beforeCaret === "" || beforeCaret.endsWith("\n");
}

function withReading(state: ComposerState, reading: string): Step {
	return {
		state: {
			...state,
			reading,
			candidates: reading ? plainCandidates(reading) : [],
			conversionAt: 0,
			ahead: [],
			selected: 0,
			spaces: 0,
		},
		effects: reading ? [{ type: "convert", reading }] : [],
	};
}

/** A word whose composing was interrupted, taken up again where it was. */
export function resumeReading(state: ComposerState, reading: string): Step {
	return withReading({ ...state, mode: "kana", resume: "kana" }, reading);
}

/**
 * Commit the reading as `text`, or as the selected candidate. Brackets picked on
 * the band or taken by Enter (`opens`) are opened for what goes in them; ones
 * that something else typed took with it are plain text, stopped on by space
 * or not, so that the 。 after them is not inside.
 */
export function commit(state: ComposerState, text?: string, opens = text !== undefined): Step {
	const out = text ?? state.candidates[state.selected] ?? state.reading;
	const wordReading = state.ahead.find((a) => a.word === out)?.reading;
	return {
		state: { ...state, reading: "", candidates: [], conversionAt: 0, ahead: [], selected: 0, spaces: 0 },
		effects: out
			? [
					{ type: "insert", text: out, ...(opens && isPair(out) && { pair: true as const }) },
					{
						type: "committed",
						reading: state.reading,
						text: out,
						chosen: text !== undefined || state.spaces > 0,
						...(wordReading && { wordReading }),
					},
				]
			: [],
	};
}

/** The last commit taken back: its text goes, and its reading is composed again. */
export function uncommit(state: ComposerState, last: Committed): Step {
	const again = resumeReading({ ...state, auto: null, detour: null, upper: false }, last.reading);
	return {
		state: again.state,
		effects: [{ type: "remove", text: last.text }, { type: "uncommitted", ...last }, ...again.effects],
	};
}

function then(first: Step, next: (s: ComposerState) => Step): Step {
	const second = next(first.state);
	return {
		state: second.state,
		effects: [...first.effects, ...second.effects],
	};
}

export function setMode(
	state: ComposerState,
	mode: KeyboardMode,
	auto: AutoSwitch = null,
): Step {
	const base = state.reading ? commit(state) : { state, effects: [] };
	// A switch made by hand is what an automatic one later returns to.
	const resume = auto ? (state.auto ? state.resume : state.mode) : mode;
	const detour = !auto && state.mode === "kana" && mode === "alpha" ? "" : null;
	return {
		state: { ...base.state, mode, auto, resume, upper: false, detour },
		effects: base.effects,
	};
}

/** The word that switched the mode is over: back to the mode chosen before it. */
function endAuto(state: ComposerState): ComposerState {
	if (!state.auto) return state;
	return { ...state, mode: state.resume, auto: null, upper: false };
}

function endDetour(state: ComposerState): ComposerState {
	return state.detour === null ? state : { ...state, detour: null };
}

/** Anything but more of the word, where it was being typed, ends it: the next one is not what kana was left for. */
function extendDetour(state: ComposerState, typed: string, beforeCaret: string): ComposerState {
	if (state.detour === null) return state;
	if (!/^[A-Za-z0-9_.-]$/.test(typed) || !beforeCaret.endsWith(state.detour)) return endDetour(state);
	return { ...state, detour: state.detour + typed };
}

export function typeChar(
	state: ComposerState,
	raw: string,
	field: FieldContext,
): Step {
	if (state.mode === "kana" && isReading(raw)) {
		return withReading(state, state.reading + raw);
	}
	const hadReading = state.reading !== "";
	const base = hadReading ? commit(state) : { state, effects: [] as Effect[] };
	const c = state.mode === "alpha" && state.upper ? raw.toUpperCase() : raw;
	const lineStart = !hadReading && atLineStart(field.beforeCaret);
	if (c === "/" && lineStart) {
		return then(base, (s) => {
			const switched = setMode(s, "alpha", "slash");
			return { ...switched, effects: [{ type: "insert", text: "/" }] };
		});
	}
	if (c === "@") {
		return then(base, (s) => {
			const switched = setMode(s, "alpha", "at");
			return { ...switched, effects: [{ type: "insert", text: "@" }] };
		});
	}
	return {
		state: extendDetour(base.state, c, field.beforeCaret),
		effects: [...base.effects, { type: "insert", text: c }],
	};
}

export function backspace(state: ComposerState, field: FieldContext): Step {
	if (state.reading)
		return withReading(state, [...state.reading].slice(0, -1).join(""));
	const effects: Effect[] = [{ type: "delete" }];
	// Deleting the `/` or `@` that switched to letters undoes the switch.
	const switcher =
		(state.auto === "slash" && /(^|\n)\/$/.test(field.beforeCaret)) ||
		(state.auto === "at" && field.beforeCaret.endsWith("@"));
	const shorter = state.detour ? { ...state, detour: state.detour.slice(0, -1) } : state;
	return { state: switcher ? endAuto(state) : shorter, effects };
}

/** The word being composed, given up whole. */
export function clearReading(state: ComposerState): Step {
	return withReading(state, "");
}

/** After a word was deleted from the field: the switch it began ends with it. */
export function afterWordDeleted(state: ComposerState, { beforeCaret }: FieldContext): ComposerState {
	const gone =
		(state.auto === "slash" && !currentWord(beforeCaret).startsWith("/")) ||
		(state.auto === "at" && !currentWord(beforeCaret).includes("@"));
	if (gone) return endAuto(state);
	return state.detour && !beforeCaret.endsWith(state.detour) ? { ...state, detour: "" } : state;
}

/**
 * Space goes through what the reading typed so far can be, so the words that
 * run ahead of it go: かくにん and a space never lands on 確認画面.
 */
export function space(state: ComposerState): Step {
	if (state.reading) {
		const all = state.candidates;
		// A word the conversion brought in twice is gone through once.
		const kept = all.map((_, i) => i).filter((i) => all.indexOf(all[i]) === i && !state.ahead.some((a) => a.word === all[i]));
		const next = kept.findIndex((i) => i > state.selected);
		return {
			state: {
				...state,
				candidates: kept.map((i) => all[i]),
				ahead: [],
				selected: Math.max(0, next),
				spaces: state.spaces + 1,
			},
			effects:
				state.spaces === 0 ? [{ type: "more", reading: state.reading }] : [],
		};
	}
	return { state: endDetour(endAuto(state)), effects: [{ type: "insert", text: " " }] };
}

/**
 * Enter commits a conversion and does nothing else; only a bare Enter sends.
 * Sending keeps a mode chosen by hand: a shell's next command is letters too.
 */
export function enter(state: ComposerState): Step {
	if (state.reading) return commit(state, undefined, true);
	return { state: endDetour(endAuto(state)), effects: [{ type: "submit" }] };
}

export function newline(state: ComposerState): Step {
	const base = state.reading
		? commit(state)
		: { state, effects: [] as Effect[] };
	return {
		state: endDetour(base.state),
		effects: [...base.effects, { type: "insert", text: "\n" }],
	};
}

/** A whole phrase typed by one key, after what is being composed. */
export function insertPhrase(state: ComposerState, text: string): Step {
	const base = state.reading ? commit(state) : { state, effects: [] as Effect[] };
	return { state: endDetour(base.state), effects: [...base.effects, { type: "insert", text }] };
}

/** The dakuten key: tapped, the last kana steps through its forms; flicked, it takes that mark. */
export function dakuten(state: ComposerState, mark?: KanaMark): Step {
	const chars = [...state.reading];
	const last = chars.at(-1);
	const next = last ? (mark ? markKana(last, mark) : nextDakuten(last)) : null;
	if (!next) return { state, effects: [] };
	return withReading(state, chars.slice(0, -1).join("") + next);
}

export function toggleUpper(state: ComposerState): Step {
	return { state: { ...state, upper: !state.upper }, effects: [] };
}

/** Puts what is known of the reading beside its kana, before any converter answers. */
export function receiveSuggestions(state: ComposerState, reading: string, found: Suggestions): ComposerState {
	if (state.reading !== reading) return state;
	const lead = found.lead ?? reading;
	const ownWords = [reading, toKatakana(reading), lead, ...found.learned, ...found.terms, ...found.same, ...found.pairs];
	const ahead = found.ahead.filter((a) => !ownWords.includes(a.word));
	return {
		...state,
		candidates: unique([lead, reading, ...found.learned, ...found.terms, ...ahead.map((a) => a.word), ...found.same, ...found.pairs, toKatakana(reading)]),
		// Kana that leads is a word picked, not a place being kept.
		conversionAt: found.lead ? 1 : 0,
		ahead,
		selected: 0,
	};
}

/**
 * The converter's answer for `reading`, in the place kept for it; the kana that
 * kept it goes to the end. No other place changes what it types, since a finger
 * may be on its way to it: an answer that is on the band already stays there
 * too. Dropped when the reading has changed since it was asked for, because a
 * late answer would replace the candidates of a word the person has gone on
 * typing.
 */
export function receiveCandidates(state: ComposerState, reading: string, found: string[]): ComposerState {
	if (state.reading !== reading) return state;
	const [best, ...others] = unique(found);
	if (!best) return state;
	const candidates = [...state.candidates];
	const place = state.conversionAt;
	// Not free when kana leads, and not wanted when a learned word before it is the answer.
	const free = candidates[place] === reading && best !== reading && !candidates.slice(0, place).includes(best);
	if (free) {
		candidates[place] = best;
		candidates.push(reading);
	}
	candidates.push(...[best, ...others].filter((c) => !candidates.includes(c)));
	return { ...state, candidates, ahead: state.ahead.filter((a) => a.word !== best) };
}

/**
 * More candidates for `reading`, asked for by a space. They go before the kana
 * at the end. The place space is at stays the chosen one, so one that had come
 * to the kana is on the first word that kana gave way to.
 */
export function receiveMore(state: ComposerState, reading: string, found: string[]): ComposerState {
	if (state.reading !== reading) return state;
	const base = state.candidates[state.conversionAt] === reading ? receiveCandidates(state, reading, found.slice(0, 1)) : state;
	const added = unique(found).filter((c) => !base.candidates.includes(c));
	if (added.length === 0) return base;
	const kana = plainCandidates(reading);
	let end = base.candidates.length;
	while (end - 1 > base.conversionAt && kana.includes(base.candidates[end - 1])) end--;
	return { ...base, candidates: [...base.candidates.slice(0, end), ...added, ...base.candidates.slice(end)] };
}

/** The conversion with a clause of it written another way: the one Enter commits, as one picked by hand. */
export function rewrite(state: ComposerState, text: string): ComposerState {
	const candidates = unique([text, ...state.candidates]);
	return {
		...state,
		candidates,
		conversionAt: candidates.indexOf(state.candidates[state.conversionAt]),
		selected: 0,
		spaces: Math.max(1, state.spaces),
	};
}

/** The word the caret is at the end of: what a `/` candidate is matched against. */
export function currentWord(beforeCaret: string): string {
	return /[^\s]*$/.exec(beforeCaret)?.[0] ?? "";
}

/**
 * The `@` mention the caret is at the end of, from the `@` that starts it: the
 * first one at the start of the word or right after a character a path does
 * not use. So `バグは@src/a` mentions `src/a`, while the `@` of a folder named
 * `@types` (`@node_modules/@types/`) is part of the path.
 */
export function atWord(beforeCaret: string): string | null {
	const word = currentWord(beforeCaret);
	for (let i = word.indexOf("@"); i >= 0; i = word.indexOf("@", i + 1)) {
		if (i === 0 || !/[\w.\-/~@]/.test(word[i - 1])) return word.slice(i);
	}
	return null;
}

function deletions(count: number): Effect[] {
	return Array.from({ length: count }, (): Effect => ({ type: "delete" }));
}

/**
 * A `/` or `@` candidate chosen: the last `replace` characters of the field
 * become `text` and a space, and the word that switched the mode is over. A
 * folder (`open`) keeps the word going, so the next level can be picked.
 */
export function complete(
	state: ComposerState,
	replace: number,
	text: string,
	open = false,
): Step {
	const deletes = deletions(replace);
	if (open) return { state, effects: [...deletes, { type: "insert", text }] };
	return {
		state: endAuto(state),
		effects: [...deletes, { type: "insert", text: `${text} ` }],
	};
}

/**
 * An English word chosen for the one `typed` so far. No space
 * follows: Japanese does, more often than not.
 */
export function pickWord(state: ComposerState, typed: string, word: string): Step {
	return {
		state: state.detour !== null && typed.endsWith(state.detour)
			? { ...state, mode: "kana", resume: "kana", detour: null, upper: false }
			: state,
		effects: [...deletions(typed.length), { type: "insert", text: word }],
	};
}
