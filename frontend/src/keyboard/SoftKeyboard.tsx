import { CornerDownLeft, Delete } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { englishWordAt, matchEnglishWords } from "../../../shared/english-words";
import { isPhone } from "../utils/device-type";
import {
	type ComposerState,
	type Effect,
	type KeyboardMode,
	type Step,
	backspace,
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
	resumeReading,
	setMode,
	space,
	toggleUpper,
	typeChar,
} from "./composer";
import { useEnglishWords } from "./english-words";
import { useKanaKanji } from "./kana-kanji";
import { ModelDownloadChip } from "./ModelDownload";
import type { PutAway } from "./put-away";
import { PutAwayHint } from "./PutAwayHint";
import type { KeyTarget } from "./key-target";
import { isKeyboardHandle, useKeyboardOnScreen } from "./on-screen";
import { useStepAside } from "./system-keyboard";
import { letterRowHeight } from "./placement";
import { type Pop, popCenter, usePressable } from "./pressable";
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

/** A key in the row above the letters, supplied by whoever hosts the keyboard. */
export interface RowKey {
	id: string;
	label: ReactNode;
	onPress: () => void;
	tone?: "danger";
	/** Latched: the key's effect waits on the next one. */
	active?: boolean;
	/** Held down, it goes on pressing. */
	repeat?: boolean;
	/** A label too wide for a phone's key at the size of the others. */
	small?: boolean;
	/** What the key does with Ctrl held (Ctrl+arrow moves by a word). Without it Ctrl is let go and the key does what it always does. */
	withCtrl?: () => void;
}

/**
 * Turns a reading into candidates. Optional: without one, a reading commits as
 * hiragana or katakana.
 */
export interface Converter {
	convert(reading: string, before: string): Promise<string[]>;
	more?(reading: string, before: string): Promise<string[]>;
}

interface SoftKeyboardProps {
	target: KeyTarget;
	/** A bare Enter: the host sends what the field holds. */
	onSubmit: () => void;
	/** The system key: the host hands the field to the system keyboard. */
	onSystemKeyboard: () => void;
	defaultMode?: KeyboardMode;
	rowKeys?: RowKey[];
	/** Chips in the band while nothing is being composed, beside paste. */
	bandKeys?: RowKey[];
	/** Keys of the row that have no room in it: at the band's right end, over the row's last ones, while no candidates are shown. */
	sideKeys?: RowKey[];
	/** Defaults to the page's kana-kanji conversion. */
	converter?: Converter;
	/** Candidates for a `/` or `@` word, and text to offer with nothing typed. */
	words?: WordSource;
	/** Changes when the keyboard types into another pane: everything starts over. */
	resetKey?: string;
	/** The word being composed, for a host that shows it where the text will land. */
	onReading?: (reading: string) => void;
	/**
	 * Offers Ctrl: latched by its key, the next letter goes out as its control
	 * character. Only where keys reach a program, so only with a pane.
	 */
	onControl?: (code: string) => void;
	/** What puts this keyboard away, for the hint in the band. */
	putAway?: PutAway;
	className?: string;
}

/** English words offered at once: past these, another letter is quicker than looking. */
const MAX_ENGLISH = 12;

/** The longest Enter waits for a conversion before committing what it has. */
const ENTER_WAIT_MS = 800;

const AT_KEY: FlickKey = ["@", "", "", "", ""];

/** Pop-up slot positions around the key's center, in px, for [center, left, up, right, down]. */
const POP_OFFSETS: ReadonlyArray<readonly [number, number]> = [
	[0, 0],
	[-52, 0],
	[0, -52],
	[52, 0],
	[0, 52],
];

/**
 * A key of the host's row. It fires on release, and a finger slid off it
 * cancels: `^C` sits between `⇧Tab` and another key, and a slip must not send it.
 */
function RowButton({
	rowKey: k,
	takeCtrl,
	giveCtrl,
}: {
	rowKey: RowKey;
	takeCtrl?: () => boolean;
	giveCtrl?: () => void;
}) {
	// Ctrl taken as the finger goes down holds for every repeat of that press,
	// so a held Ctrl+arrow goes on moving by words. A press that sent nothing
	// (slid off, or taken back by the system) hands it back.
	const heldCtrl = useRef(false);
	const sentWithCtrl = useRef(false);
	const handBack = () => {
		if (heldCtrl.current && !sentWithCtrl.current) giveCtrl?.();
	};
	const { down, handlers: pressHandlers } = usePressable(
		(dir) => {
			if (dir !== 0) {
				handBack();
				return;
			}
			if (heldCtrl.current && k.withCtrl) {
				sentWithCtrl.current = true;
				k.withCtrl();
			} else k.onPress();
		},
		undefined,
		k.repeat,
		() => {
			sentWithCtrl.current = false;
			heldCtrl.current = takeCtrl?.() ?? false;
		},
		handBack,
	);
	const handlers = {
		...pressHandlers,
		onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
			pressHandlers.onPointerUp(e);
			heldCtrl.current = false;
		},
		onPointerCancel: (e: React.PointerEvent<HTMLElement>) => {
			pressHandlers.onPointerCancel(e);
			heldCtrl.current = false;
		},
	};
	return (
		<button
			type="button"
			tabIndex={-1}
			aria-pressed={k.active ?? undefined}
			className={`flex-1 min-w-0 h-11 rounded-lg border bg-th-surface-hover font-mono ${k.small ? "text-[10px]" : "text-[12.5px]"} font-medium select-none touch-none ${
				down ? KEY_DOWN : ""
			} ${k.active ? "ring-2 ring-inset ring-th-text text-th-text" : ""} ${k.tone === "danger" ? "text-th-error border-th-error/40" : "text-th-text-soft border-th-border"}`}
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

/** The width in which `side` keys are as wide as those of the row of `count` below, and right over its last ones. */
function sideWidth(side: number, count: number): string {
	const keys = `(100% - ${2 * ROW_PAD}rem - ${(count - 1) * ROW_GAP}px)`;
	return `calc(${keys} * ${side / count} + ${(side - 1) * ROW_GAP}px + ${ROW_PAD}rem)`;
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
}: {
	children: ReactNode;
	sub?: string;
	/** What it types by flick, in the order left, up, right, down; an empty string writes nothing. */
	hints?: readonly string[];
	onRelease: (dir: 0 | 1 | 2 | 3 | 4) => void;
	pop?: { chars: readonly string[]; show: (p: Pop | null) => void };
	className?: string;
	tall?: boolean;
	label?: string;
	repeat?: boolean;
}) {
	const { down, handlers } = usePressable(onRelease, pop, repeat);
	return (
		<button
			type="button"
			aria-label={label}
			tabIndex={-1}
			className={`${KEY_BASE} ${className} ${down ? KEY_DOWN : ""} ${tall ? "row-span-2" : ""}`}
			{...handlers}
		>
			{children}
			{sub && (
				<small className="absolute bottom-[3px] inset-x-0 text-center text-[9.5px] tracking-wide text-th-text-muted">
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
	converter: given,
	words,
	resetKey,
	onReading,
	onControl,
	putAway = "swipe",
	className = "",
}: SoftKeyboardProps) {
	const { t } = useTranslation();
	const root = useRef<HTMLDivElement>(null);
	useKeyboardOnScreen(root);
	const aside = useStepAside();
	const pageConverter = useKanaKanji();
	const converter = given ?? pageConverter;
	const stateRef = useRef<ComposerState>(initialState(defaultMode));
	const defaultModeRef = useRef(defaultMode);
	defaultModeRef.current = defaultMode;
	const [state, setState] = useState<ComposerState>(stateRef.current);
	const [pop, setPop] = useState<Pop | null>(null);
	const [toast, setToast] = useState<string | null>(null);
	const [fieldEmpty, setFieldEmpty] = useState(true);
	const [word, setWord] = useState("");
	const [wordCandidates, setWordCandidates] = useState<WordCandidate[]>([]);
	const [ctrl, setCtrl] = useState(false);
	const ctrlRef = useRef(false);
	const armCtrl = (on: boolean) => {
		ctrlRef.current = on;
		setCtrl(on);
	};
	/**
	 * Lets Ctrl go if it is held, and sends `c` as its control code when it
	 * has one: true when the key's own effect is to be skipped. A latch is
	 * never left waiting on a key it did not apply to.
	 */
	const takeCtrl = (c?: string): boolean => {
		if (!ctrlRef.current) return false;
		armCtrl(false);
		const code = c && onControl ? controlCode(c) : null;
		if (!code || !onControl) return false;
		onControl(code);
		return true;
	};
	const readingRef = useRef(onReading);
	readingRef.current = onReading;
	useEffect(() => readingRef.current?.(state.reading), [state.reading]);
	useEffect(() => () => readingRef.current?.(""), []);

	const update = useCallback((next: ComposerState) => {
		stateRef.current = next;
		setState(next);
	}, []);

	// A different pane starts afresh: a word composed for the last one does not follow.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useEffect(() => {
		update(initialState(defaultModeRef.current));
		ctrlRef.current = false;
		setCtrl(false);
	}, [resetKey, update]);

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
		};
	}, [target, update]);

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

	/** The conversion asked for and not yet answered, which Enter waits on. */
	const pending = useRef<{ reading: string; done: Promise<unknown> } | null>(null);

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

	const ask = useCallback(
		(effect: Extract<Effect, { type: "convert" | "more" }>) => {
			if (!converter) return;
			const before = target.beforeCaret();
			const call =
				effect.type === "convert"
					? converter.convert(effect.reading, before)
					: converter.more?.(effect.reading, before);
			if (call && effect.type === "convert") {
				const entry = { reading: effect.reading, done: call.catch(() => {}) };
				pending.current = entry;
				void entry.done.then(() => {
					if (pending.current === entry) pending.current = null;
				});
			}
			call
				?.then((found) => {
					const selected = effect.type === "more" ? 1 : 0;
					update(
						receiveCandidates(
							stateRef.current,
							effect.reading,
							found,
							selected,
						),
					);
				})
				.catch((err) => console.warn("keyboard: conversion failed", err));
		},
		[converter, target, update],
	);

	const run = useCallback(
		(step: Step) => {
			update(step.state);
			for (const effect of step.effects) {
				switch (effect.type) {
					case "insert":
						target.insert(effect.text);
						break;
					case "delete":
						target.deleteBackward();
						break;
					case "submit":
						onSubmit();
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
		[ask, onSubmit, target, update],
	);

	// The word the keyboard was put away in the middle of, where the target held it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, as the keyboard comes up
	useEffect(() => {
		const reading = target.takeHeld?.();
		if (reading) run(resumeReading(stateRef.current, reading));
	}, [target]);

	/**
	 * Enter commits the first candidate. Pressed before the conversion of the
	 * reading has come back, that would be the kana, or the kanji, depending
	 * on how busy the phone was; so it waits a moment for the answer.
	 */
	const pressEnter = () => {
		const s = stateRef.current;
		const waiting = pending.current;
		if (!s.reading || s.spaces > 0 || waiting?.reading !== s.reading) {
			run(enter(s));
			return;
		}
		void Promise.race([waiting.done, new Promise((r) => window.setTimeout(r, ENTER_WAIT_MS))]).then(() => {
			if (stateRef.current.reading === s.reading) run(enter(stateRef.current));
		});
	};

	const field = () => ({ beforeCaret: target.beforeCaret() });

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

	// Ctrl takes a letter, so its latch shows the letters.
	const alpha = state.mode === "alpha" || ctrl;
	const layout = alpha ? ALPHA_LAYOUT : KANA_LAYOUT;
	const popTarget = { show: setPop };

	const known = useEnglishWords(state.mode === "alpha");
	const typed = state.mode === "alpha" && !state.auto && !ctrl ? englishWordAt(word) : "";
	const english = useMemo(() => matchEnglishWords(known, typed, MAX_ENGLISH), [known, typed]);

	const popAt = pop && popCenter(pop, window.innerWidth, window.innerHeight);

	// Another letter is a new list, and its best is at the start.
	const band = useRef<HTMLDivElement>(null);
	const matched = state.reading || (state.auto ? word : typed);
	// biome-ignore lint/correctness/useExhaustiveDependencies: what the list is for changing is the trigger
	useLayoutEffect(() => {
		if (band.current) band.current.scrollLeft = 0;
	}, [matched]);

	const typeKey = (c: string) => {
		if (takeCtrl(c)) return;
		run(typeChar(stateRef.current, c, field()));
	};
	/** A key at the left edge: one character of its own, and four by flick. */
	const edgeKey = (f: FlickKey, face: string) => (
		<Key
			className={`${KEY_FN} ${face} font-mono`}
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
					sub={t("softKeyboard.small")}
					label={t("softKeyboard.dakuten")}
					onRelease={() => run(dakuten(stateRef.current))}
				>
					゛゜
				</Key>
			);
		}
		if (f[0] === CASE_KEY) {
			return (
				<Key
					key={i}
					className={`${KEY_FN} ${state.upper ? "ring-2 ring-inset ring-th-text" : ""}`}
					label={t("softKeyboard.case")}
					hints={f.slice(1)}
					pop={{ chars: f, ...popTarget }}
					onRelease={(d) => (d && f[d] ? typeKey(f[d]) : run(toggleUpper(stateRef.current)))}
				>
					{state.upper ? "A" : "a/A"}
				</Key>
			);
		}
		const chars = state.upper ? f.map((c) => c.toUpperCase()) : f;
		const letters = f.filter((c) => /^[a-z]$/.test(c)).join("");
		const face = alpha && letters ? letters : f[0];
		return (
			<Key
				key={i}
				className={`${KEY_CHAR} ${alpha ? "!text-[17px]" : ""}`}
				// Left, up and a fourth letter are on the key's face already.
				hints={alpha ? ["", "", letters.length === 3 ? f[3] : "", f[4]] : undefined}
				pop={{ chars, ...popTarget }}
				onRelease={(d) => typeKey(f[d] || f[0])}
			>
				{state.upper ? face.toUpperCase() : face}
			</Key>
		);
	};

	const hostKey = (k: RowKey) => (
		<RowButton
			key={k.id}
			takeCtrl={() => {
				if (!ctrlRef.current || !k.withCtrl) return false;
				armCtrl(false);
				return true;
			}}
			giveCtrl={() => armCtrl(true)}
			rowKey={{
				...k,
				onPress: () => {
					if (ctrlRef.current && k.withCtrl) {
						armCtrl(false);
						k.withCtrl();
						return;
					}
					takeCtrl();
					k.onPress();
				},
			}}
		/>
	);
	// Candidates get the band's whole width.
	const bandFree = !state.reading && !state.auto && english.length === 0;
	const bandTurned = useRef<{ free: boolean; at: number }>({ free: bandFree, at: Number.NEGATIVE_INFINITY });
	useLayoutEffect(() => {
		const last = bandTurned.current;
		if (last.free === bandFree) return;
		const now = performance.now();
		// Free for less than that, the side keys never took a press: nobody is
		// still reaching for them, and picking candidates in a row goes on.
		const passing = !bandFree && now - last.at < STRAY_PRESS_MS;
		bandTurned.current = { free: bandFree, at: passing ? Number.NEGATIVE_INFINITY : now };
	}, [bandFree]);
	const download = bandFree && !given && <ModelDownloadChip />;
	const row = useRef<HTMLDivElement>(null);
	const side = useRef<HTMLDivElement>(null);
	const line = useRef<HTMLDivElement>(null);
	const pickedAt = useRef(Number.NEGATIVE_INFINITY);
	const strayPress = useRef(false);
	// Candidates and the side keys take each other's place under the finger, and
	// a side key pressed for a candidate runs something in the pane.
	const isForWhatWasThere = (pressed: Element, at: number) => {
		const under = sideKeys.length > 0 ? row.current?.children[row.current.children.length - sideKeys.length] : undefined;
		// By the button that was given the press, not by where the finger was: a
		// browser gives a touch just off a button to that button.
		return (
			!!under &&
			at - bandTurned.current.at < STRAY_PRESS_MS &&
			(bandFree
				? !!side.current?.contains(pressed)
				: pressed.getBoundingClientRect().right > under.getBoundingClientRect().left)
		);
	};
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
				: !!row.current?.contains(pressed) && isForPickedCandidate(e));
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

	const modeLabel = ctrl ? "Ctrl" : state.mode === "kana" ? "あ" : state.upper ? "ABC" : "abc";
	const autoLabel =
		state.auto === "slash"
			? t("softKeyboard.afterSlash")
			: state.auto === "at"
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
					<div className={bandFree && sideKeys.length > 0 ? "mr-[5px] flex h-12 min-w-0 flex-1 flex-wrap items-center overflow-hidden [&_[data-put-away-hint]]:pr-1" : "contents"}>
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
									<button
										type="button"
										key={c}
										onPointerDown={(e) => e.preventDefault()}
										onClick={() => run(commit(stateRef.current, c))}
										className={i === state.selected ? CANDIDATE_SELECTED : CANDIDATE_PLAIN}
									>
										{c}
									</button>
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
					{bandFree && sideKeys.length > 0 && (
						<div
							ref={side}
							className="flex shrink-0"
							style={{ gap: ROW_GAP, paddingRight: `${ROW_PAD}rem`, width: sideWidth(sideKeys.length, rowKeys.length + (onControl ? 1 : 0)) }}
						>
							{sideKeys.map(hostKey)}
						</div>
					)}
				</div>

				{(rowKeys.length > 0 || onControl) && (
					<div ref={row} className="flex pb-1.5" style={{ gap: ROW_GAP, paddingInline: `${ROW_PAD}rem` }}>
						{onControl && (
							<RowButton
								rowKey={{
									id: "ctrl",
									label: "Ctrl",
									active: ctrl,
									onPress: () => armCtrl(!ctrlRef.current),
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
						repeat
						onRelease={() => {
							takeCtrl();
							run(backspace(stateRef.current, field()));
						}}
					>
						<Delete className="w-5 h-5" />
					</Key>

					<Key
						className={KEY_FN}
						label={t("softKeyboard.switchMode")}
						onRelease={() =>
							run(
								setMode(
									stateRef.current,
									stateRef.current.mode === "kana" ? "alpha" : "kana",
								),
							)
						}
					>
						{state.mode === "kana" ? "abc" : "あ"}
					</Key>
					{charKey(layout[3], 3)}
					{charKey(layout[4], 4)}
					{charKey(layout[5], 5)}
					<Key
						className={KEY_FN}
						label={t("softKeyboard.space")}
						onRelease={() => {
							if (!stateRef.current.reading && takeCtrl(" ")) return;
							takeCtrl();
							run(space(stateRef.current));
						}}
					>
						{state.reading ? t("softKeyboard.next") : t("softKeyboard.space")}
					</Key>

					{edgeKey(state.mode === "kana" ? AT_KEY : DASH_KEY, "!text-[19px]")}
					{charKey(layout[6], 6)}
					{charKey(layout[7], 7)}
					{charKey(layout[8], 8)}
					<Key
						tall
						className="bg-th-text text-th-bg"
						label={t("softKeyboard.enter")}
						sub={t("softKeyboard.newlineHint")}
						pop={{
							chars: ["↵", "", t("softKeyboard.newline"), "", ""],
							...popTarget,
						}}
						onRelease={(d) => {
							takeCtrl();
							if (d === 2) run(newline(stateRef.current));
							else pressEnter();
						}}
					>
						<CornerDownLeft className="w-6 h-6" />
					</Key>

					<Key
						className={KEY_FN}
						label={t("softKeyboard.system")}
						sub={t("softKeyboard.systemSub")}
						onRelease={() => {
							if (stateRef.current.reading) run(commit(stateRef.current));
							onSystemKeyboard();
						}}
					>
						OS
					</Key>
					{charKey(layout[9], 9)}
					{charKey(layout[10], 10)}
					{charKey(layout[11], 11)}
				</div>
			</div>

			{/* Above every layer a keyboard is drawn in, a field's over a dialog (10050) included. */}
			{pop &&
				popAt &&
				createPortal(
					<div
						data-testid="flick-pop"
						className="fixed z-[10060] pointer-events-none"
						style={{ left: popAt.x, top: popAt.y }}
					>
						{pop.chars.map((c, i) =>
							c ? (
								<span
									// biome-ignore lint/suspicious/noArrayIndexKey: the slot is the identity
									key={i}
									className={`absolute w-[50px] h-[50px] -ml-[25px] -mt-[25px] grid place-items-center rounded-[10px] font-semibold shadow-lg ${
										[...c].length > 2 ? "text-[12px]" : "text-[22px]"
									} ${
										i === pop.dir
											? "bg-th-text text-th-bg"
											: "bg-th-surface-active text-th-text"
									}`}
									style={{
										transform: `translate(${POP_OFFSETS[i][0]}px, ${POP_OFFSETS[i][1]}px)`,
									}}
								>
									{c}
								</span>
							) : null,
						)}
					</div>,
					document.body,
				)}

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
