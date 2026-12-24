import { CornerDownLeft, Delete } from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { englishWordAt, matchEnglishWords } from "../../../shared/english-words";
import { useLongPress } from "../hooks/useLongPress";
import { sessionVocabulary } from "../hooks/usePeerSessionsWatcher";
import { isPhone } from "../utils/device-type";
import { showToast as showPageToast } from "../utils/toast";
import {
	type Committed,
	type ComposerState,
	type Effect,
	type KeyboardMode,
	type Step,
	afterWordDeleted,
	backspace,
	clearReading,
	commit,
	atWord,
	complete,
	currentWord,
	dakuten,
	enter,
	initialState,
	newline,
	pickWord,
	receiveCandidates,
	receiveMore,
	receiveSuggestions,
	resumeReading,
	setMode,
	space,
	toggleUpper,
	typeChar,
	uncommit,
} from "./composer";
import { useEnglishWords } from "./english-words";
import { useKanaKanji } from "./kana-kanji";
import { learned, useLearnedWords } from "./learned-words";
import { ModelDownloadChip } from "./ModelDownload";
import type { PutAway } from "./put-away";
import { PutAwayHint } from "./PutAwayHint";
import { KeyQueue } from "./key-queue";
import type { KeyTarget } from "./key-target";
import { isKeyboardHandle, keepKeyboardLook, slideKeyboardIn, useKeyboardOnScreen } from "./on-screen";
import { loadDictionary, suggest } from "./suggestions";
import { useStepAside } from "./system-keyboard";
import { letterRowHeight } from "./placement";
import { FlickGuide } from "./FlickGuide";
import { type GuideLook, type ShowPop, usePressable } from "./pressable";
import type { WordCandidate, WordSource } from "./word-candidates";
import { controlCode } from "./terminal-keys";
import {
	ALPHA_LAYOUT,
	CASE_KEY,
	DAKUTEN_KEY,
	DASH_KEY,
	type FlickKey,
	KANA_LAYOUT,
	SLASH_KEY,
} from "./layouts";

/** What a key of the row does flicked to one side. */
export interface RowFlick {
	/** Shown in the guide. */
	face: string;
	onPress: () => void;
	/** What it does with Ctrl or Shift held (Ctrl+arrow moves by a word), and `again` while the key is held. */
	withModifiers?: (held: Held, again: boolean) => void;
}

/** The modifiers latched for the next key. */
export interface Held {
	ctrl: boolean;
	shift: boolean;
}

const NONE_HELD: Held = { ctrl: false, shift: false };

/** A key in the row above the letters, supplied by whoever hosts the keyboard. */
export interface RowKey {
	id: string;
	label: ReactNode;
	/** Left out by a key that does nothing tapped. */
	onPress?: () => void;
	withModifiers?: (held: Held, again: boolean) => void;
	/** The key that latches Shift, instead of anything of its own. */
	latchesShift?: boolean;
	/** Latched: the key's effect waits on the next one. */
	active?: boolean;
	/** Left, up, right, down. A side without one cancels the press. */
	flicks?: readonly (RowFlick | undefined)[];
	guide?: GuideLook;
	/** How far a flick is, where it must not be made by a tap that slipped. */
	flickPx?: number;
	/** Goes on pressing while held to a side. */
	repeats?: boolean;
	/** Its share of the row, where a key's is 1. */
	span?: number;
	/** What it is called, where its label does not say. */
	name?: string;
}

/**
 * Turns a reading into candidates. Optional: without one, a reading commits as
 * hiragana or katakana.
 */
export interface Converter {
	convert(reading: string, before: string): Promise<string[]>;
	more?(reading: string, before: string): Promise<string[]>;
}

/** For a send button beside the keyboard, which sends what Enter would. */
export interface KeyboardKeys {
	/** Commits what is being composed, once its conversion is back, and then sends. */
	send(send: () => void): void;
}

/** On such a button: a press on it does not hurry what waits, as one anywhere else outside the keyboard does. */
export const WAITS_FOR_KEYBOARD = { "data-waits-for-keyboard": true } as const;

interface SoftKeyboardProps {
	keysRef?: RefObject<KeyboardKeys | null>;
	/** Whether keys are waiting on a conversion: text is on its way that the target does not have yet. */
	onWaiting?: (waiting: boolean) => void;
	target: KeyTarget;
	/** A bare Enter: the host sends what the field holds. */
	onSubmit: () => void;
	/** The system key: the host hands the field to the system keyboard. */
	onSystemKeyboard: () => void;
	defaultMode?: KeyboardMode;
	rowKeys?: RowKey[];
	/** Chips in the band while nothing is being composed, beside paste. */
	bandKeys?: RowKey[];
	/**
	 * Keys in the band while no candidates are shown, for a keyboard with no row:
	 * the first in the middle, where a thumb reaches it, the others at the right end.
	 */
	sideKeys?: RowKey[];
	/** Leaves them there beside the candidates of a `/` or `@` word. */
	sideKeysStay?: boolean;
	/** Defaults to the page's kana-kanji conversion. */
	converter?: Converter;
	/** Candidates for a `/` or `@` word, and text to offer with nothing typed. */
	words?: WordSource;
	/** The session typed into, whose own names are offered. */
	session?: { id: string; peerId?: string };
	/** Changes when the keyboard types into another pane: everything starts over. */
	resetKey?: string;
	/** The word being composed, for a host that shows it where the text will land. */
	onReading?: (reading: string) => void;
	/**
	 * Offers Ctrl: latched by its key, the next letter goes out as its control
	 * character. Only where keys reach a program, so only with a pane.
	 */
	onControl?: (code: string, char: string) => void;
	/** What puts this keyboard away, for the hint in the band. */
	putAway?: PutAway;
	className?: string;
}

/** English words offered at once: past these, another letter is quicker than looking. */
const MAX_ENGLISH = 12;

const DAKUTEN_FLICKS = [undefined, "dakuten", "small", "handakuten", undefined] as const;

const AT_KEY: FlickKey = ["@", "", "", "", ""];

/**
 * A key of the host's row. It fires on release, and a finger slid off it
 * cancels: Esc stops an agent, and a slip must not send it.
 */
function RowButton({
	rowKey: k,
	takeHeld,
	giveHeld,
	showPop,
}: {
	rowKey: RowKey;
	takeHeld?: () => Held | null;
	giveHeld?: (held: Held) => void;
	showPop?: ShowPop;
}) {
	// A modifier taken as the finger goes down holds for every repeat of that press,
	// so a held Ctrl+arrow goes on moving by words. A press that sent nothing
	// (slid off, or taken back by the system) hands it back.
	const held = useRef<Held | null>(null);
	/** The finger pressing the key: the last of those put on it. */
	const finger = useRef<number | null>(null);
	const sentWithIt = useRef(false);
	const handBack = () => {
		if (held.current && !sentWithIt.current) giveHeld?.(held.current);
	};
	const { down, handlers: pressHandlers } = usePressable(
		(dir, again) => {
			const action = dir === 0 ? k : k.flicks?.[dir - 1];
			if (!action?.onPress) {
				handBack();
				return;
			}
			if (held.current && action.withModifiers) {
				sentWithIt.current = true;
				action.withModifiers(held.current, again);
			} else action.onPress();
		},
		k.flicks && showPop && { chars: ["", ...k.flicks.map((f) => f?.face ?? "")], show: showPop, flickPx: k.flickPx, look: k.guide },
		k.repeats && "flick",
		() => {
			// A second finger on the key takes over what the first one held.
			if (held.current && !sentWithIt.current) return;
			sentWithIt.current = false;
			held.current = takeHeld?.() ?? null;
		},
		handBack,
	);
	const handlers = {
		...pressHandlers,
		onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
			finger.current = e.pointerId;
			pressHandlers.onPointerDown(e);
		},
		onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
			pressHandlers.onPointerUp(e);
			if (e.pointerId === finger.current) held.current = null;
		},
		onPointerCancel: (e: React.PointerEvent<HTMLElement>) => {
			pressHandlers.onPointerCancel(e);
			if (e.pointerId === finger.current) held.current = null;
		},
	};
	return (
		<button
			type="button"
			tabIndex={-1}
			aria-label={k.name}
			aria-pressed={k.active ?? undefined}
			// The basis is the borders, which no key is narrower than: from 0 the shares would come out uneven.
			style={{ flex: `${k.span ?? 1} 1 ${(k.span ?? 1) * 2}px` }}
			className={`relative min-w-0 h-11 rounded-lg border bg-th-surface-hover font-mono text-[12.5px] font-medium select-none touch-none ${
				down ? KEY_DOWN : ""
			} ${k.active ? "ring-2 ring-inset ring-th-text text-th-text" : ""} text-th-text-soft border-th-border`}
			{...handlers}
		>
			{k.label}
		</button>
	);
}

/** Between the row's keys, in px, and at each end of the row, in rem. */
const ROW_GAP = 5;
const ROW_PAD = 0.375;
/** How long after the band changes hands a press is still meant for what was there. */
const STRAY_PRESS_MS = 400;

/** How wide a key at the band's end is for each of its spans. */
const SIDE_KEY_PX = 50;

/** The width of side keys next to each other. */
function sideKeysWidth(keys: readonly RowKey[]): number {
	return keys.reduce((sum, k) => sum + (k.span ?? 1), 0) * SIDE_KEY_PX + (keys.length - 1) * ROW_GAP;
}

const KEY_BASE =
	"relative grid place-items-center rounded-[9px] select-none touch-none shadow-[0_1px_0_rgba(0,0,0,0.35)] transition-colors";
const KEY_CHAR = "bg-th-surface-active text-th-text text-[21px] font-medium";
const KEY_FN =
	"bg-th-surface-hover text-th-text-soft text-[14px] font-semibold";
const KEY_DOWN = "brightness-125";
/** What is offered for the word being typed, kana or letters. */
const CANDIDATE = "shrink-0 h-11 px-3 rounded-[9px] border text-[15px] whitespace-nowrap";
const CANDIDATE_PLAIN = `${CANDIDATE} bg-th-surface-hover text-th-text border-th-border`;
const CANDIDATE_SELECTED = `${CANDIDATE} bg-th-text text-th-bg border-th-text font-semibold`;
const CHIP =
	"shrink-0 h-11 px-3 rounded-[9px] border border-th-border bg-th-surface-hover text-th-text text-[14px] whitespace-nowrap";
const CHIP_MONO = `${CHIP} font-mono !text-[13px]`;

/** A candidate for the reading. One that was learned is forgotten by holding it. */
function Candidate({
	text,
	selected,
	onPick,
	onForget,
}: {
	text: string;
	selected: boolean;
	onPick: (text: string) => void;
	onForget?: () => void;
}) {
	const { consumeLongPress, handlers } = useLongPress(onForget);
	// The conversion may arrive under the finger: what was there as it went down is what it meant.
	const pressed = useRef<string | null>(null);
	return (
		<button
			type="button"
			data-candidate
			// Not prevented: a mouse's hold is counted from the mousedown that would
			// then not come. The keyboard's own keeps the field its focus.
			onPointerDown={() => {
				pressed.current = text;
			}}
			onClick={(e) => {
				if (!consumeLongPress(e)) onPick(pressed.current ?? text);
				pressed.current = null;
			}}
			{...handlers}
			className={selected ? CANDIDATE_SELECTED : CANDIDATE_PLAIN}
		>
			{text}
		</button>
	);
}

/** Where a key writes what each flick types: at the edge the finger goes to. Left, up, right, down. */
const HINT_AT = [
	"left-[5px] top-1/2 -translate-y-1/2",
	"top-[2px] inset-x-0 text-center",
	"right-[5px] top-1/2 -translate-y-1/2",
	"bottom-[2px] inset-x-0 text-center",
] as const;

function Key({
	children,
	sub,
	hints,
	onRelease,
	pop,
	className = "",
	tall,
	label,
	repeat,
	waiting = false,
}: {
	children: ReactNode;
	sub?: string;
	/** What it types by flick, in the order left, up, right, down; an empty string writes nothing. */
	hints?: readonly string[];
	onRelease: (dir: 0 | 1 | 2 | 3 | 4) => void;
	pop?: { chars: readonly string[]; show: ShowPop };
	className?: string;
	tall?: boolean;
	label?: string;
	repeat?: boolean;
	/** Pressed, and yet to be carried out: it stays down. */
	waiting?: boolean;
}) {
	const { down, handlers } = usePressable(onRelease, pop, repeat);
	return (
		<button
			type="button"
			aria-label={label}
			aria-busy={waiting || undefined}
			tabIndex={-1}
			className={`${KEY_BASE} ${className} ${down || waiting ? KEY_DOWN : ""} ${tall ? "row-span-2" : ""}`}
			{...handlers}
		>
			{children}
			{sub && (
				<small className="absolute bottom-[3px] inset-x-0 whitespace-pre-line text-center text-[9.5px] leading-[1.3] tracking-wide text-th-text-muted">
					{sub}
				</small>
			)}
			{hints?.map(
				(c, i) =>
					c && (
						<small
							key={HINT_AT[i]}
							aria-hidden
							className={`absolute font-mono text-[11px] font-medium leading-none text-th-text-secondary ${HINT_AT[i]}`}
						>
							{c}
						</small>
					),
			)}
		</button>
	);
}

export function SoftKeyboard({
	target,
	onSubmit,
	onSystemKeyboard,
	defaultMode = "kana",
	rowKeys = [],
	bandKeys = [],
	sideKeys = [],
	sideKeysStay = false,
	converter: given,
	words,
	session,
	resetKey,
	onReading,
	onControl,
	putAway = "swipe",
	className = "",
	keysRef,
	onWaiting,
}: SoftKeyboardProps) {
	const { t } = useTranslation();
	const root = useRef<HTMLDivElement>(null);
	useKeyboardOnScreen(root);
	useLayoutEffect(() => {
		const el = root.current;
		if (!el) return;
		slideKeyboardIn(el);
		return () => keepKeyboardLook(el);
	}, []);
	const aside = useStepAside();
	const pageConverter = useKanaKanji();
	const converter = given ?? pageConverter;
	const stateRef = useRef<ComposerState>(initialState(defaultMode));
	const defaultModeRef = useRef(defaultMode);
	defaultModeRef.current = defaultMode;
	const [state, setState] = useState<ComposerState>(stateRef.current);
	const guide = useRef<ShowPop>(null);
	const [toast, setToast] = useState<string | null>(null);
	const [fieldEmpty, setFieldEmpty] = useState(true);
	const [word, setWord] = useState("");
	const [wordCandidates, setWordCandidates] = useState<WordCandidate[]>([]);
	const [{ ctrl, shift }, setHeld] = useState(NONE_HELD);
	const heldRef = useRef(NONE_HELD);
	const hold = useCallback((next: Held) => {
		heldRef.current = next;
		setHeld(next);
	}, []);
	/** Goes up with every key that uses a latch up. */
	const keyCount = useRef(0);
	const takenAt = useRef(0);
	/** Back from a press that did nothing, unless another finger's key has been typed since. */
	const giveBack = (held: Held) => {
		if (keyCount.current !== takenAt.current) return;
		const now = heldRef.current;
		hold({ ctrl: held.ctrl || now.ctrl, shift: held.shift || now.shift });
	};
	/** Lets go of what is latched, and says what it was. A latch is never left waiting on a key it did not apply to. */
	const letGo = (): Held => {
		keyCount.current++;
		const held = heldRef.current;
		if (held.ctrl || held.shift) hold(NONE_HELD);
		return held;
	};
	/** Sends `c` as its control code where Ctrl was held and it has one: true when the key's own effect is to be skipped. */
	const sendControl = (held: Held, c: string): boolean => {
		const code = held.ctrl && onControl ? controlCode(c) : null;
		if (!code || !onControl) return false;
		keys.press({ after: () => onControl(code, c) });
		return true;
	};
	const submitRef = useRef(onSubmit);
	submitRef.current = onSubmit;
	/**
	 * Keys that waited run one after another in one go, so the host has to have
	 * emptied the field before the next one types into it.
	 */
	const sendNow = useCallback((send: () => void) => flushSync(send), []);
	const readingRef = useRef(onReading);
	readingRef.current = onReading;
	useEffect(() => readingRef.current?.(state.reading), [state.reading]);
	useEffect(() => () => readingRef.current?.(""), []);

	const update = useCallback((next: ComposerState) => {
		stateRef.current = next;
		setState(next);
	}, []);

	/** The conversion asked for and not yet answered, which a commit waits on. */
	const pending = useRef<{ reading: string; done: Promise<unknown> } | null>(null);
	/** What the keys waiting behind a commit will have made of the state: what the keys show. */
	const [ahead, setAhead] = useState<ComposerState | null>(null);
	const aheadRef = useRef<ComposerState | null>(null);
	const [spaceWaits, setSpaceWaits] = useState(false);
	const targetRef = useRef(target);
	targetRef.current = target;
	const runRef = useRef<(step: Step) => void>(() => {});
	const [keys] = useState(
		() =>
			new KeyQueue({
				state: () => stateRef.current,
				beforeCaret: () => targetRef.current.beforeCaret(),
				run: (step) => runRef.current(step),
				pending: () => {
					const s = stateRef.current;
					return s.reading && pending.current?.reading === s.reading ? pending.current.done : null;
				},
				onAhead: (next, space) => {
					setSpaceWaits(space);
					aheadRef.current = next;
					setAhead(next);
				},
			}),
	);
	/** The last commit, and the target as it was left: what Enter flicked left takes back. */
	const lastCommit = useRef<(Committed & { mark: string }) | null>(null);

	// A different pane starts afresh: a word composed for the last one does not
	// follow, nor do keys that waited on it. A layout effect, so that no answer
	// comes in between and types them into the new one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useLayoutEffect(() => {
		keys.drop();
		lastCommit.current = null;
		update(initialState(defaultModeRef.current));
		hold(NONE_HELD);
	}, [resetKey, keys, update, hold]);

	// Anything done outside the keyboard may move the caret, send the field or
	// go to another pane, so what waits is written before it.
	useEffect(() => {
		const onOutside = (e: Event) => {
			if (!e.isTrusted) return;
			if (e.type === "pointerdown" && root.current?.contains(e.target as Node)) return;
			if (e.type === "pointerdown" && (e.target as Element).closest?.("[data-waits-for-keyboard]")) return;
			keys.finish();
			// A tap or a key of the terminal's own changes a line only the program knows.
			if (targetRef.current.kind === "pane") lastCommit.current = null;
			targetRef.current.forgetPairs?.();
		};
		document.addEventListener("pointerdown", onOutside, true);
		document.addEventListener("keydown", onOutside, true);
		return () => {
			document.removeEventListener("pointerdown", onOutside, true);
			document.removeEventListener("keydown", onOutside, true);
		};
	}, [keys]);

	// The same pane changing its first mode (an agent started or quit in it)
	// changes the mode for the next word, and leaves the one being composed alone.
	useEffect(() => {
		const s = stateRef.current;
		if (s.defaultMode === defaultMode) return;
		const busy = s.reading !== "" || s.auto !== null;
		update(
			busy
				? { ...s, defaultMode }
				: { ...s, defaultMode, mode: defaultMode, resume: defaultMode, upper: false },
		);
	}, [defaultMode, update]);

	useEffect(() => {
		const sync = () => {
			setFieldEmpty(target.isEmpty());
			setWord(currentWord(target.beforeCaret()));
		};
		sync();
		const unwatch = target.watch(sync);
		// A word being composed when the keyboard goes is the target's to keep
		// or hold (a field keeps it, as the system's IME does), not to carry over.
		const keep = () => {
			if (target.away) target.away(() => keys.finish());
			else keys.finish();
			const state = stateRef.current;
			if (!state.reading) return;
			target.keep(state.reading);
			update(commit(state, "").state);
		};
		const field = target.blurTarget?.();
		const onBlur = (e: FocusEvent) => {
			if (!isKeyboardHandle(e.relatedTarget)) keep();
		};
		field?.addEventListener("blur", onBlur);
		return () => {
			unwatch();
			field?.removeEventListener("blur", onBlur);
			keep();
			// Out of sight, nothing here hears of a key or a tap on the terminal.
			target.forgetPairs?.();
		};
	}, [target, keys, update]);

	// The host empties the field itself (sending, history, the clear button)
	// without an input event; the field is read again after each render.
	useLayoutEffect(() => {
		setFieldEmpty(target.isEmpty());
		setWord(currentWord(target.beforeCaret()));
	});

	const toastTimer = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
		},
		[],
	);

	// The band follows the word as typed; an answer for a word since changed is dropped.
	useEffect(() => {
		if (state.reading || !words) {
			setWordCandidates([]);
			return;
		}
		if (state.auto === "slash" && word.startsWith("/") && words.slash) {
			setWordCandidates(words.slash(word));
			return;
		}
		const mention = atWord(word);
		if (state.auto === "at" && mention && words.at) {
			let current = true;
			words.at(mention.slice(1)).then(
				(found) => current && setWordCandidates(found),
				() => current && setWordCandidates([]),
			);
			return () => {
				current = false;
			};
		}
		setWordCandidates([]);
	}, [state.auto, state.reading, word, words]);

	const sessionRef = useRef(session);
	sessionRef.current = session;

	const ask = useCallback(
		(effect: Extract<Effect, { type: "convert" | "more" }>) => {
			// At once, whatever the converter is doing: these are looked up in the page.
			if (effect.type === "convert") {
				const into = sessionRef.current;
				const vocabulary = into && sessionVocabulary(into.id, into.peerId);
				update(receiveSuggestions(stateRef.current, effect.reading, suggest(effect.reading, vocabulary)));
			}
			if (!converter) return;
			const before = target.beforeCaret();
			const call =
				effect.type === "convert"
					? converter.convert(effect.reading, before)
					: converter.more?.(effect.reading, before);
			// More candidates are not waited for: they take several times one conversion,
			// over half a second on a slow phone, and space has the band to go through.
			if (call && effect.type === "convert") {
				const entry = { reading: effect.reading, done: call.catch(() => {}) };
				pending.current = entry;
				void entry.done.then(() => {
					if (pending.current === entry) pending.current = null;
				});
			}
			call
				?.then((found) => {
					const receive = effect.type === "more" ? receiveMore : receiveCandidates;
					update(receive(stateRef.current, effect.reading, found));
				})
				.catch((err) => console.warn("keyboard: conversion failed", err));
		},
		[converter, target, update],
	);

	/** What the last commit taught, to be taken back with it. */
	const lastLearned = useRef<string | null>(null);

	const run = useCallback(
		(step: Step) => {
			update(step.state);
			for (const effect of step.effects) {
				switch (effect.type) {
					case "insert":
						if (effect.pair) target.insertPair(effect.text);
						else target.insert(effect.text);
						break;
					case "delete":
						target.deleteBackward();
						break;
					case "remove":
						target.remove(effect.text);
						break;
					case "committed": {
						const { type: _, ...committed } = effect;
						lastCommit.current = { ...committed, mark: target.mark() };
						lastLearned.current = learned.use(effect.wordReading ?? effect.reading, effect.text, effect.chosen);
						break;
					}
					case "uncommitted":
						lastCommit.current = null;
						// Before the reading is looked up again: a word taken back is not offered for having been picked.
						if (lastLearned.current) learned.undo(lastLearned.current);
						lastLearned.current = null;
						break;
					case "submit":
						sendNow(() => submitRef.current());
						break;
					case "convert":
					case "more":
						ask(effect);
						break;
				}
			}
			setFieldEmpty(target.isEmpty());
			setWord(currentWord(target.beforeCaret()));
			// Sending empties the field on the host's next render.
			if (step.effects.some((e) => e.type === "submit")) {
				requestAnimationFrame(() => setFieldEmpty(target.isEmpty()));
			}
		},
		[ask, sendNow, target, update],
	);

	runRef.current = run;

	useImperativeHandle(
		keysRef,
		() => ({ send: (send) => keys.press({ step: (s) => commit(s), after: () => sendNow(send), once: "send" }) }),
		[keys, sendNow],
	);
	const waitingRef = useRef(onWaiting);
	waitingRef.current = onWaiting;
	const waiting = ahead !== null;
	useLayoutEffect(() => {
		if (!waiting) return;
		waitingRef.current?.(true);
		return () => waitingRef.current?.(false);
	}, [waiting]);

	// The word the keyboard was put away in the middle of, where the target held it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, as the keyboard comes up
	useEffect(() => {
		const reading = target.takeHeld?.();
		if (reading) run(resumeReading(stateRef.current, reading));
	}, [target]);

	const press = (step: (s: ComposerState, field: { beforeCaret: string }) => Step, after?: () => void) =>
		keys.press({ step, after });
	/** The state the next press will meet. */
	const upcoming = () => aheadRef.current ?? stateRef.current;

	const undoCommit = () =>
		keys.press({
			after: () => {
				const last = lastCommit.current;
				if (!last || stateRef.current.reading || last.mark !== target.mark()) return;
				if (!target.canRemove(last.text)) return;
				const { mark: _, ...committed } = last;
				run(uncommit(stateRef.current, committed));
			},
		});

	const deleteWord = () =>
		keys.press({
			after: () => {
				if (stateRef.current.reading) {
					run(clearReading(stateRef.current));
					return;
				}
				target.deleteWord();
				run({ state: afterWordDeleted(stateRef.current, { beforeCaret: target.beforeCaret() }), effects: [] });
			},
		});

	const showToast = (text: string) => {
		setToast(text);
		if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
		toastTimer.current = window.setTimeout(() => setToast(null), 1800);
	};

	const paste = async () => {
		try {
			const text = await navigator.clipboard.readText();
			if (text) target.insert(text);
			setFieldEmpty(target.isEmpty());
		} catch (err) {
			showToast(t("softKeyboard.pasteFailed"));
			console.warn("keyboard: clipboard read failed", err);
		}
	};

	// Ctrl and Shift take a letter, so their latch shows the letters.
	const face = ahead ?? state;
	const alpha = face.mode === "alpha" || ctrl || shift;
	const upper = face.upper || shift;
	const layout = alpha ? ALPHA_LAYOUT : KANA_LAYOUT;
	const popTarget: { show: ShowPop } = { show: (next) => guide.current?.(next) };

	useEffect(() => {
		const load = () => {
			if (document.visibilityState !== "visible") return;
			void loadDictionary();
			void learned.load();
		};
		load();
		// Picked on another device meanwhile.
		document.addEventListener("visibilitychange", load);
		return () => document.removeEventListener("visibilitychange", load);
	}, []);
	// Which candidates can be forgotten follows the list.
	useLearnedWords();
	const readingOf = (candidate: string) => state.ahead.find((a) => a.word === candidate)?.reading ?? state.reading;
	const forget = (candidate: string) => {
		const id = learned.forget(readingOf(candidate), candidate);
		const again = () => press((s) => (s.reading ? resumeReading(s, s.reading) : { state: s, effects: [] }));
		again();
		showPageToast({
			text: t("softKeyboard.forgotten", { word: candidate }),
			actions: [
				{
					label: t("softKeyboard.forgottenUndo"),
					run: () => {
						learned.undo(id);
						again();
					},
				},
			],
		});
	};

	const known = useEnglishWords(state.mode === "alpha");
	const typed = state.mode === "alpha" && !state.auto && !ctrl ? englishWordAt(word) : "";
	const english = useMemo(() => matchEnglishWords(known, typed, MAX_ENGLISH), [known, typed]);

	// Another letter is a new list, and its best is at the start.
	const band = useRef<HTMLDivElement>(null);
	const matched = state.reading || (state.auto ? word : typed);
	// biome-ignore lint/correctness/useExhaustiveDependencies: what the list is for changing is the trigger
	useLayoutEffect(() => {
		if (band.current) band.current.scrollLeft = 0;
	}, [matched]);

	const typeKey = (c: string) => {
		const held = letGo();
		if (sendControl(held, c)) return;
		press((s, field) => typeChar(s, held.shift ? c.toUpperCase() : c, field));
	};
	/** A key at the left edge: one character of its own, and four by flick. */
	const edgeKey = (f: FlickKey, size: string) => (
		<Key
			className={`${KEY_FN} ${size} font-mono`}
			label={f[0]}
			hints={f.slice(1)}
			pop={{ chars: f, ...popTarget }}
			onRelease={(d) => typeKey(f[d] || f[0])}
		>
			{f[0]}
		</Key>
	);

	const charKey = (f: FlickKey, i: number) => {
		if (f[0] === DAKUTEN_KEY) {
			return (
				<Key
					key={i}
					className={KEY_FN}
					// ゛ and ゜ stand on the sides they are flicked to already.
					hints={["", t("softKeyboard.small"), "", ""]}
					label={t("softKeyboard.dakuten")}
					pop={{ chars: ["゛゜", "゛", t("softKeyboard.small"), "゜", ""], ...popTarget }}
					onRelease={(d) => press((s) => dakuten(s, DAKUTEN_FLICKS[d]))}
				>
					゛゜
				</Key>
			);
		}
		if (f[0] === CASE_KEY) {
			return (
				<Key
					key={i}
					className={`${KEY_FN} ${face.upper ? "ring-2 ring-inset ring-th-text" : ""}`}
					label={t("softKeyboard.case")}
					hints={f.slice(1)}
					pop={{ chars: f, ...popTarget }}
					onRelease={(d) => {
						if (d && f[d]) return typeKey(f[d]);
						letGo();
						press(toggleUpper);
					}}
				>
					{face.upper ? "A" : "a/A"}
				</Key>
			);
		}
		const chars = upper ? f.map((c) => c.toUpperCase()) : f;
		const letters = f.filter((c) => /^[a-z]$/.test(c)).join("");
		const shown = alpha && letters ? letters : f[0];
		return (
			<Key
				key={i}
				className={`${KEY_CHAR} ${alpha ? "!text-[17px]" : ""}`}
				// Left, up and a fourth letter are on the key's face already.
				hints={alpha ? ["", "", letters.length === 3 ? f[3] : "", f[4]] : undefined}
				pop={{ chars, ...popTarget }}
				onRelease={(d) => typeKey(f[d] || f[0])}
			>
				{upper ? shown.toUpperCase() : shown}
			</Key>
		);
	};

	/** What a key of the host's does, in its turn behind the keys that wait. */
	const queued = ({ onPress, withModifiers }: Pick<RowFlick, "onPress" | "withModifiers">) => ({
		onPress: () => {
			letGo();
			keys.press({ after: onPress });
		},
		withModifiers: withModifiers && ((held: Held, again: boolean) => keys.press({ after: () => withModifiers(held, again) })),
	});
	const hostKey = (k: RowKey) => (
		<RowButton
			key={k.id}
			takeHeld={() => {
				const { ctrl, shift } = heldRef.current;
				if (!ctrl && !shift) return null;
				if (!k.withModifiers && !k.flicks?.some((f) => f?.withModifiers)) return null;
				const held = letGo();
				takenAt.current = keyCount.current;
				return held;
			}}
			giveHeld={giveBack}
			showPop={popTarget.show}
			rowKey={{
				...k,
				...(k.onPress && queued({ ...k, onPress: k.onPress })),
				flicks: k.flicks?.map((f) => f && { ...f, ...queued(f) }),
				...(k.latchesShift && {
					active: shift,
					onPress: () => hold({ ...heldRef.current, shift: !heldRef.current.shift }),
				}),
			}}
		/>
	);
	// Candidates get the band's whole width.
	const bandFree = !state.reading && !state.auto && english.length === 0;
	const sideShown = sideKeys.length > 0 && (bandFree || (!!state.auto && !state.reading && (sideKeysStay || wordCandidates.length === 0)));
	const sideWas = useRef(sideShown);
	const sideBackAt = useRef(Number.NEGATIVE_INFINITY);
	useLayoutEffect(() => {
		if (sideShown && !sideWas.current) sideBackAt.current = performance.now();
		sideWas.current = sideShown;
	}, [sideShown]);
	const download = bandFree && !given && <ModelDownloadChip short={sideKeys.length > 0} />;
	const side = useRef<HTMLDivElement>(null);
	const line = useRef<HTMLDivElement>(null);
	const pickedAt = useRef(Number.NEGATIVE_INFINITY);
	const strayPress = useRef(false);
	// The side keys come back under a finger still picking candidates, and one
	// pressed for a candidate runs something in the pane.
	const isForWhatWasThere = (pressed: Element, at: number) =>
		// By the button that was given the press, not by where the finger was: a
		// browser gives a touch just off a button to that button.
		sideShown && at - sideBackAt.current < STRAY_PRESS_MS && !!side.current?.contains(pressed);
	// A second touch where a candidate was finds a chip that came back there, or,
	// near the band's bottom, nothing, and is given to the key below. One that is
	// on that key is its own.
	const isForPickedCandidate = (e: React.PointerEvent) =>
		bandFree &&
		e.timeStamp - pickedAt.current < STRAY_PRESS_MS &&
		!!line.current?.contains(document.elementFromPoint(e.clientX, e.clientY));
	const dropStrayPress = (e: React.PointerEvent) => {
		const pressed = (e.target as Element).closest("button");
		strayPress.current =
			!!pressed &&
			(line.current?.contains(pressed)
				? isForWhatWasThere(pressed, e.timeStamp) || isForPickedCandidate(e)
				: isForPickedCandidate(e));
		if (!strayPress.current) return;
		e.preventDefault();
		e.stopPropagation();
	};
	const dropStrayClick = (e: React.MouseEvent) => {
		if (strayPress.current) e.stopPropagation();
		// With the band not free, its buttons are the candidates.
		else if (!bandFree && band.current?.contains((e.target as Element).closest("button"))) pickedAt.current = e.timeStamp;
		strayPress.current = false;
	};

	/** What the backspace deletes flicked left. */
	const wordLabel = t(face.reading ? "softKeyboard.wholeReading" : "softKeyboard.oneWord");
	const modeLabel = ctrl ? (shift ? "Ctrl ⇧" : "Ctrl") : shift ? "⇧" : face.mode === "kana" ? "あ" : face.upper ? "ABC" : "abc";
	const autoLabel =
		face.auto === "slash"
			? t("softKeyboard.afterSlash")
			: face.auto === "at"
				? t("softKeyboard.afterAt")
				: null;

	return (
		<div
			ref={root}
			// Hidden rather than taken away: what is being composed is kept.
			className={`bg-th-surface select-none ${className} ${aside ? "hidden" : ""}`}
			data-soft-keyboard
			data-aside={aside || undefined}
			onContextMenu={(e) => e.preventDefault()}
			// A press between the keys leaves the field its focus. Here rather than
			// on the slot, because a keyboard portaled into the slot reports its
			// events to the component that rendered it, not to the slot.
			onMouseDown={(e) => e.preventDefault()}
		>
			{/* A flick pad is sized for a thumb, so a wide screen centers it rather than stretching it. */}
			<div className="mx-auto max-w-[480px]" onPointerDownCapture={dropStrayPress} onClickCapture={dropStrayClick}>
				<div ref={line} className="flex items-center">
					{/* Beside the side keys the hint gives way first: what does not fit on the one line shown wraps out of sight. */}
					<div className={sideShown ? "mr-[5px] flex h-12 min-w-0 flex-1 flex-wrap items-center overflow-hidden [&_[data-put-away-hint]]:pr-1" : "contents"}>
					<div ref={band} className={`flex min-w-0 ${sideKeys.length > 0 ? "max-w-full flex-auto" : "flex-1"} items-center gap-1.5 h-12 px-2 overflow-x-auto [scrollbar-width:none]`}>
						<span
							className={`shrink-0 px-1.5 py-0.5 rounded-md border font-mono text-[11px] font-semibold ${
								autoLabel
									? "border-th-warning text-th-text"
									: "border-th-border text-th-text-secondary"
							}`}
						>
							{modeLabel}
							{autoLabel && ` · ${autoLabel}`}
						</span>
						{state.reading && (
							<span className="shrink-0 px-0.5 text-[15px] text-th-text border-b-2 border-th-text whitespace-nowrap">
								{state.reading}
							</span>
						)}
						{state.reading
							? state.candidates.map((c, i) => (
									<Candidate
										// By place: the conversion's answer changes a button's word, not which button is there.
										// biome-ignore lint/suspicious/noArrayIndexKey: see above
										key={`${state.reading}:${i}`}
										text={c}
										selected={i === state.selected}
										onPick={(picked) => keys.pick(commit(stateRef.current, picked))}
										onForget={learned.list.has(readingOf(c), c) ? () => forget(c) : undefined}
									/>
								))
							: state.auto
								? wordCandidates.map((c) => (
										<button
											type="button"
											key={c.text}
											onPointerDown={(e) => e.preventDefault()}
											onClick={() => {
												// An agent's `@` stays as the mention. A shell's goes once a
												// file is picked, and stays while folders are walked through.
												const dropAt = words?.atIsPlain && !c.open;
												const replaced =
													state.auto === "at"
														? [...(atWord(word) ?? "")].length - (dropAt ? 0 : 1)
														: [...word].length;
												run(complete(stateRef.current, replaced, c.text, c.open));
											}}
											className={CHIP_MONO}
										>
											{c.label}
										</button>
									))
								: english.length > 0
									? english.map((w) => (
											<button
												type="button"
												key={w}
												onPointerDown={(e) => e.preventDefault()}
												onClick={() => run(pickWord(stateRef.current, typed, w))}
												className={CANDIDATE_PLAIN}
											>
												{w}
											</button>
										))
								: (
									<>
										{(fieldEmpty || target.kind === "pane") && (
											<button
												type="button"
												onPointerDown={(e) => e.preventDefault()}
												onClick={paste}
												className={CHIP}
											>
												{t("softKeyboard.paste")}
											</button>
										)}
										{bandKeys.map((k) => (
											<button
												type="button"
												key={k.id}
												onPointerDown={(e) => e.preventDefault()}
												onClick={k.onPress}
												className={CHIP}
											>
												{k.label}
											</button>
										))}
										{words?.quick?.map((q) => (
											<button
												type="button"
												key={q}
												onPointerDown={(e) => e.preventDefault()}
												onClick={() => {
													target.insert(q);
													setFieldEmpty(target.isEmpty());
												}}
												className={CHIP_MONO}
											>
												{q.trim() === q ? q : `␣${q.trim()}␣`}
											</button>
										))}
									</>
								)}
					</div>
					{sideKeys.length === 0 && download}
					{bandFree && <PutAwayHint way={putAway} />}
					</div>
					{sideKeys.length > 0 && download}
					{sideShown && (
						<div
							ref={side}
							className="flex shrink-0"
							style={{ paddingRight: `${ROW_PAD}rem`, width: `calc(50% + ${sideKeysWidth(sideKeys.slice(0, 1)) / 2}px)` }}
						>
							{[sideKeys.slice(0, 1), sideKeys.slice(1)].map((keys) => (
								<div key={keys[0]?.id} className="flex last:ml-auto" style={{ gap: ROW_GAP, width: sideKeysWidth(keys) }}>
									{keys.map(hostKey)}
								</div>
							))}
						</div>
					)}
				</div>

				{(rowKeys.length > 0 || onControl) && (
					<div className="flex pb-1.5" style={{ gap: ROW_GAP, paddingInline: `${ROW_PAD}rem` }}>
						{onControl && (
							<RowButton
								rowKey={{
									id: "ctrl",
									label: "Ctrl",
									active: ctrl,
									onPress: () => hold({ ...heldRef.current, ctrl: !heldRef.current.ctrl }),
								}}
							/>
						)}
						{rowKeys.map(hostKey)}
					</div>
				)}

				{/* At the bottom of a phone the keys stand off the edge, for a flick down
				    from the last row. The gesture bar's own space counts towards it. In
				    a slot the slot's edge is not the screen's. */}
				<div
					className="grid gap-[5px] px-1.5 pb-[max(20px,calc(8px+env(safe-area-inset-bottom,0px)))] in-data-docked-keyboard:pb-[calc(8px+env(safe-area-inset-bottom,0px))] touch-none"
					style={{
						gridTemplateColumns: "1fr 1.32fr 1.32fr 1.32fr 1fr",
						gridTemplateRows: `repeat(4, ${letterRowHeight(isPhone())}px)`,
					}}
				>
					{edgeKey(SLASH_KEY, "!text-[22px] !font-bold")}
					{charKey(layout[0], 0)}
					{charKey(layout[1], 1)}
					{charKey(layout[2], 2)}
					<Key
						className={KEY_FN}
						label={t("softKeyboard.backspace")}
						sub={`←${wordLabel}`}
						pop={{ chars: ["⌫", wordLabel, "", "", ""], ...popTarget }}
						repeat
						onRelease={(d) => {
							letGo();
							if (d === 1) deleteWord();
							else press(backspace);
						}}
					>
						<Delete className="w-5 h-5" />
					</Key>

					<Key
						className={KEY_FN}
						label={t("softKeyboard.switchMode")}
						onRelease={() => {
							// Letters are shown while one is latched, whichever mode is under them.
							letGo();
							press((s) => setMode(s, s.mode === "kana" ? "alpha" : "kana"));
						}}
					>
						{face.mode === "kana" ? "abc" : "あ"}
					</Key>
					{charKey(layout[3], 3)}
					{charKey(layout[4], 4)}
					{charKey(layout[5], 5)}
					<Key
						className={KEY_FN}
						label={t("softKeyboard.space")}
						waiting={spaceWaits}
						onRelease={() => {
							const held = letGo();
							if (!upcoming().reading && sendControl(held, " ")) return;
							press(space);
						}}
					>
						{face.reading ? t("softKeyboard.next") : t("softKeyboard.space")}
					</Key>

					{edgeKey(face.mode === "kana" ? AT_KEY : DASH_KEY, "!text-[19px]")}
					{charKey(layout[6], 6)}
					{charKey(layout[7], 7)}
					{charKey(layout[8], 8)}
					<Key
						tall
						className="bg-th-text text-th-bg"
						label={t("softKeyboard.enter")}
						sub={`↑${t("softKeyboard.newline")}\n←${t("softKeyboard.undoCommit")}`}
						pop={{
							chars: ["↵", t("softKeyboard.undoCommit"), t("softKeyboard.newline"), "", ""],
							...popTarget,
						}}
						onRelease={(d) => {
							const { shift } = letGo();
							if (d === 1) undoCommit();
							else if (d === 2 || shift) press(newline);
							else keys.press({ step: enter, once: "enter" });
						}}
					>
						<CornerDownLeft className="w-6 h-6" />
					</Key>

					<Key
						className={KEY_FN}
						label={t("softKeyboard.system")}
						sub={t("softKeyboard.systemSub")}
						onRelease={() => {
							press((s) => commit(s), onSystemKeyboard);
						}}
					>
						OS
					</Key>
					{charKey(layout[9], 9)}
					{charKey(layout[10], 10)}
					{charKey(layout[11], 11)}
				</div>
			</div>

			<FlickGuide ref={guide} />

			{toast &&
				createPortal(
					<div className="fixed left-1/2 top-14 -translate-x-1/2 z-[10060] px-3 py-1.5 rounded-lg bg-th-text text-th-bg text-[13px]">
						{toast}
					</div>,
					document.body,
				)}
		</div>
	);
}

/** Shown where Hrdle's keyboard was while the system's stands in for it. */
export function OwnKeyboardReturn({ onReturn }: { onReturn: () => void }) {
	const { t } = useTranslation();
	return (
		<div className="flex justify-end px-2 py-1 bg-th-surface">
			<button
				type="button"
				onPointerDown={(e) => e.preventDefault()}
				onClick={onReturn}
				className="h-11 px-3 rounded-lg border border-th-border bg-th-surface-hover text-th-text-soft text-[12.5px]"
			>
				{t("softKeyboard.backToOwn")}
			</button>
		</div>
	);
}
