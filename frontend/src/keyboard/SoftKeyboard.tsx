import { CornerDownLeft, Delete } from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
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
	receiveCandidates,
	setMode,
	space,
	toggleUpper,
	typeChar,
} from "./composer";
import { type Field, beforeCaret, deleteBackward, insertText, placeText } from "./field";
import { useKanaKanji } from "./kana-kanji";
import type { WordCandidate, WordSource } from "./word-candidates";
import {
	ALPHA_LAYOUT,
	CASE_KEY,
	DAKUTEN_KEY,
	type FlickKey,
	KANA_LAYOUT,
	flickDirection,
} from "./layouts";

/** A key in the row above the letters, supplied by whoever hosts the keyboard. */
export interface RowKey {
	id: string;
	label: ReactNode;
	onPress: () => void;
	tone?: "danger";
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
	target: RefObject<Field | null>;
	/** A bare Enter: the host sends what the field holds. */
	onSubmit: () => void;
	/** The system key: the host hands the field to the system keyboard. */
	onSystemKeyboard: () => void;
	/** Backspace with the field empty: a terminal deletes in the pane instead. */
	onEmptyBackspace?: () => void;
	defaultMode?: KeyboardMode;
	rowKeys?: RowKey[];
	/** Defaults to the page's kana-kanji conversion. */
	converter?: Converter;
	/** Candidates for a `/` or `@` word, and text to offer with nothing typed. */
	words?: WordSource;
	/** Changes when the keyboard types into another pane: everything starts over. */
	resetKey?: string;
	className?: string;
}

function vibrate(ms = 6) {
	try {
		navigator.vibrate?.(ms);
	} catch {
		// Not every browser lets a page vibrate.
	}
}

/** Pop-up slot positions around the key's center, in px, for [center, left, up, right, down]. */
const POP_OFFSETS: ReadonlyArray<readonly [number, number]> = [
	[0, 0],
	[-52, 0],
	[0, -52],
	[52, 0],
	[0, 52],
];

interface Pop {
	x: number;
	y: number;
	chars: readonly string[];
	dir: number;
}

/**
 * Pointer handling shared by every key that can be flicked: the direction the
 * finger went decides which of the key's slots it meant, and the slot is
 * reported on release. Keys with one action report slot 0.
 */
const REPEAT_AFTER_MS = 420;
/** The longest Enter waits for a conversion before committing what it has. */
const ENTER_WAIT_MS = 800;
const REPEAT_EVERY_MS = 70;

function usePressable(
	onRelease: (dir: 0 | 1 | 2 | 3 | 4) => void,
	pop?: { chars: readonly string[]; show: (p: Pop | null) => void },
	repeat = false,
) {
	const start = useRef<{
		x: number;
		y: number;
		id: number;
		cx: number;
		cy: number;
	} | null>(null);
	const dir = useRef<0 | 1 | 2 | 3 | 4>(0);
	const [down, setDown] = useState(false);
	const timer = useRef<number | null>(null);
	const repeated = useRef(false);
	/** When a pointer last fired: the click that follows a tap is the same press. */
	const firedAt = useRef(0);
	const release = useRef(onRelease);
	release.current = onRelease;

	const stopRepeat = () => {
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = null;
	};
	useEffect(
		() => () => {
			if (timer.current !== null) window.clearTimeout(timer.current);
		},
		[],
	);

	const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
		// Keeps the field focused, so the caret and its selection stay put.
		e.preventDefault();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// A synthetic pointer cannot be captured.
		}
		const r = e.currentTarget.getBoundingClientRect();
		start.current = {
			x: e.clientX,
			y: e.clientY,
			id: e.pointerId,
			cx: r.left + r.width / 2,
			cy: r.top + r.height / 2,
		};
		dir.current = 0;
		setDown(true);
		vibrate();
		repeated.current = false;
		if (repeat) {
			// Held down, the key goes on firing, as the system's backspace does.
			const tick = (delay: number) => {
				timer.current = window.setTimeout(() => {
					repeated.current = true;
					release.current(0);
					tick(REPEAT_EVERY_MS);
				}, delay);
			};
			tick(REPEAT_AFTER_MS);
		}
	};
	const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		const d = flickDirection(e.clientX - s.x, e.clientY - s.y);
		if (d === dir.current) return;
		dir.current = d;
		if (d) stopRepeat();
		if (d) vibrate(4);
		if (pop) {
			const shown = pop.chars[d] ? d : 0;
			pop.show({ x: s.cx, y: s.cy, chars: pop.chars, dir: shown });
		}
	};
	const finish = (e: React.PointerEvent<HTMLElement>, fire: boolean) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		start.current = null;
		setDown(false);
		stopRepeat();
		pop?.show(null);
		firedAt.current = performance.now();
		if (fire && !repeated.current) onRelease(dir.current);
	};
	return {
		down,
		handlers: {
			// Assistive technology that only clicks still presses the key.
			onClick: () => {
				if (performance.now() - firedAt.current < 1000) return;
				onRelease(0);
			},
			onPointerDown,
			onPointerMove,
			onPointerUp: (e: React.PointerEvent<HTMLElement>) => finish(e, true),
			onPointerCancel: (e: React.PointerEvent<HTMLElement>) => finish(e, false),
		},
	};
}

/**
 * A key of the host's row. It fires on release, and a finger slid off it
 * cancels: `^C` sits between `⇧Tab` and `^R`, and a slip must not send it.
 */
function RowButton({ rowKey: k }: { rowKey: RowKey }) {
	const { down, handlers } = usePressable((dir) => {
		if (dir === 0) k.onPress();
	});
	return (
		<button
			type="button"
			tabIndex={-1}
			className={`flex-1 min-w-0 h-11 rounded-lg border bg-th-surface-hover font-mono text-[12.5px] font-medium select-none touch-none ${
				down ? KEY_DOWN : ""
			} ${k.tone === "danger" ? "text-th-error border-th-error/40" : "text-th-text-soft border-th-border"}`}
			{...handlers}
		>
			{k.label}
		</button>
	);
}

const KEY_BASE =
	"relative grid place-items-center rounded-[9px] select-none touch-none shadow-[0_1px_0_rgba(0,0,0,0.35)] transition-colors";
const KEY_CHAR = "bg-th-surface-active text-th-text text-[21px] font-medium";
const KEY_FN =
	"bg-th-surface-hover text-th-text-soft text-[14px] font-semibold";
const KEY_DOWN = "brightness-125";
const CHIP =
	"shrink-0 h-11 px-3 rounded-[9px] border border-th-border bg-th-surface-hover text-th-text text-[14px] whitespace-nowrap";
const CHIP_MONO = `${CHIP} font-mono !text-[13px]`;

function Key({
	children,
	sub,
	onRelease,
	pop,
	className = "",
	tall,
	label,
	repeat,
}: {
	children: ReactNode;
	sub?: string;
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
		</button>
	);
}

export function SoftKeyboard({
	target,
	onSubmit,
	onSystemKeyboard,
	onEmptyBackspace,
	defaultMode = "kana",
	rowKeys = [],
	converter: given,
	words,
	resetKey,
	className = "",
}: SoftKeyboardProps) {
	const { t } = useTranslation();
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

	const update = useCallback((next: ComposerState) => {
		stateRef.current = next;
		setState(next);
	}, []);

	// A different pane starts afresh: a word composed for the last one does not follow.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useEffect(() => {
		update(initialState(defaultModeRef.current));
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
		const el = target.current;
		if (!el) return;
		const sync = () => {
			setFieldEmpty(el.value === "");
			setWord(currentWord(beforeCaret(el)));
		};
		sync();
		el.addEventListener("input", sync);
		// A word being composed stays in the field when it loses focus, as the
		// system's IME leaves it, rather than going with the keyboard.
		const keep = () => {
			const state = stateRef.current;
			if (!state.reading) return;
			placeText(el, state.reading);
			update(commit(state, "").state);
		};
		el.addEventListener("blur", keep);
		// The caret moved by a tap or an arrow key changes the word too.
		document.addEventListener("selectionchange", sync);
		return () => {
			el.removeEventListener("input", sync);
			el.removeEventListener("blur", keep);
			document.removeEventListener("selectionchange", sync);
			keep();
		};
	}, [target, update]);

	// The host empties the field itself (sending, history, the clear button)
	// without an input event; the field is read again after each render.
	useLayoutEffect(() => {
		const el = target.current;
		if (!el) return;
		setFieldEmpty(el.value === "");
		setWord(currentWord(beforeCaret(el)));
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
			const before = target.current ? beforeCaret(target.current) : "";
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
			const el = target.current;
			for (const effect of step.effects) {
				switch (effect.type) {
					case "insert":
						if (el) insertText(el, effect.text);
						break;
					case "delete":
						if (el) deleteBackward(el);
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
			if (el) {
				setFieldEmpty(el.value === "");
				setWord(currentWord(beforeCaret(el)));
			}
			// Sending empties the field on the host's next render.
			if (step.effects.some((e) => e.type === "submit")) {
				requestAnimationFrame(() => {
					if (target.current) setFieldEmpty(target.current.value === "");
				});
			}
		},
		[ask, onSubmit, target, update],
	);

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

	const field = () => ({
		beforeCaret: target.current ? beforeCaret(target.current) : "",
	});

	const showToast = (text: string) => {
		setToast(text);
		if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
		toastTimer.current = window.setTimeout(() => setToast(null), 1800);
	};

	const paste = async () => {
		const el = target.current;
		if (!el) return;
		try {
			const text = await navigator.clipboard.readText();
			if (text) insertText(el, text);
			setFieldEmpty(el.value === "");
		} catch (err) {
			showToast(t("softKeyboard.pasteFailed"));
			console.warn("keyboard: clipboard read failed", err);
		}
	};

	const layout = state.mode === "kana" ? KANA_LAYOUT : ALPHA_LAYOUT;
	const popTarget = { show: setPop };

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
					onRelease={() => run(toggleUpper(stateRef.current))}
				>
					{state.upper ? "A" : "a/A"}
				</Key>
			);
		}
		const chars = state.upper ? f.map((c) => c.toUpperCase()) : f;
		const letters = f.filter((c) => /^[a-z]$/.test(c)).join("");
		const face = state.mode === "alpha" && letters ? letters : f[0];
		return (
			<Key
				key={i}
				className={`${KEY_CHAR} ${state.mode === "alpha" ? "!text-[17px]" : ""}`}
				sub={state.mode === "alpha" ? f[4] : undefined}
				pop={{ chars, ...popTarget }}
				onRelease={(d) =>
					run(typeChar(stateRef.current, f[d] || f[0], field()))
				}
			>
				{state.upper ? face.toUpperCase() : face}
			</Key>
		);
	};

	const modeLabel = state.mode === "kana" ? "あ" : state.upper ? "ABC" : "abc";
	const autoLabel =
		state.auto === "slash"
			? t("softKeyboard.afterSlash")
			: state.auto === "at"
				? t("softKeyboard.afterAt")
				: null;

	return (
		<div
			className={`bg-th-surface select-none ${className}`}
			data-soft-keyboard
			onContextMenu={(e) => e.preventDefault()}
		>
			{/* A flick pad is sized for a thumb, so a wide screen centers it rather than stretching it. */}
			<div className="mx-auto max-w-[480px]">
				<div className="flex items-center gap-1.5 h-12 px-2 overflow-x-auto [scrollbar-width:none]">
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
									className={`shrink-0 h-11 px-3 rounded-[9px] border text-[15px] whitespace-nowrap ${
										i === state.selected
											? "bg-th-text text-th-bg border-th-text font-semibold"
											: "bg-th-surface-hover text-th-text border-th-border"
									}`}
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
							: (
								<>
									{fieldEmpty && (
										<button
											type="button"
											onPointerDown={(e) => e.preventDefault()}
											onClick={paste}
											className={CHIP}
										>
											{t("softKeyboard.paste")}
										</button>
									)}
									{words?.quick?.map((q) => (
										<button
											type="button"
											key={q}
											onPointerDown={(e) => e.preventDefault()}
											onClick={() => {
												const el = target.current;
												if (!el) return;
												insertText(el, q);
												setFieldEmpty(el.value === "");
											}}
											className={CHIP_MONO}
										>
											{q.trim() === q ? q : `␣${q.trim()}␣`}
										</button>
									))}
								</>
							)}
				</div>

				{rowKeys.length > 0 && (
					<div className="flex gap-[5px] px-1.5 pb-1.5">
						{rowKeys.map((k) => (
							<RowButton key={k.id} rowKey={k} />
						))}
					</div>
				)}

				<div
					className="grid gap-[5px] px-1.5 pb-[calc(8px+env(safe-area-inset-bottom))] touch-none"
					style={{
						gridTemplateColumns: "1fr 1.32fr 1.32fr 1.32fr 1fr",
						gridTemplateRows: "repeat(4, 52px)",
					}}
				>
					<Key
						className={`${KEY_FN} !text-[22px] font-mono !font-bold`}
						label="/"
						onRelease={() => run(typeChar(stateRef.current, "/", field()))}
					>
						/
					</Key>
					{charKey(layout[0], 0)}
					{charKey(layout[1], 1)}
					{charKey(layout[2], 2)}
					<Key
						className={KEY_FN}
						label={t("softKeyboard.backspace")}
						repeat
						onRelease={() => {
							const el = target.current;
							if (onEmptyBackspace && !stateRef.current.reading && el?.value === "") {
								onEmptyBackspace();
								return;
							}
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
						onRelease={() => run(space(stateRef.current))}
					>
						{state.reading ? t("softKeyboard.next") : t("softKeyboard.space")}
					</Key>

					<Key
						className={`${KEY_FN} !text-[19px] font-mono`}
						label={state.mode === "kana" ? "@" : "-"}
						onRelease={() =>
							run(
								typeChar(
									stateRef.current,
									stateRef.current.mode === "kana" ? "@" : "-",
									field(),
								),
							)
						}
					>
						{state.mode === "kana" ? "@" : "-"}
					</Key>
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
						onRelease={(d) =>
							d === 2 ? run(newline(stateRef.current)) : pressEnter()
						}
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

			{pop &&
				createPortal(
					<div
						className="fixed z-[200] pointer-events-none"
						style={{ left: pop.x, top: pop.y }}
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
					<div className="fixed left-1/2 top-14 -translate-x-1/2 z-[200] px-3 py-1.5 rounded-lg bg-th-text text-th-bg text-[13px]">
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
