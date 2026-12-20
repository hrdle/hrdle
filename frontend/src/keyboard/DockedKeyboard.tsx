import { CornerDownLeft, Delete, ImagePlus, Keyboard, KeyboardOff, PanelBottom, PictureInPicture2, TextCursorInput, X } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { type PaneWord, followKey, pickCandidate, startWord, wordQuery } from "./pane-word";
import { usePressable } from "./pressable";
import {
	type Latch,
	activeModifiers,
	afterKey,
	modifierCancel,
	modifierDown,
	modifierUp,
	noLatches,
} from "./latches";
import { type QwertyKey, QWERTY_ROWS } from "./qwerty";
import { keySequence } from "./terminal-keys";
import type { WordCandidate, WordSource } from "./word-candidates";

export type DockedMode = "keyboard" | "input";

interface DockedKeyboardProps {
	onSend: (data: string) => boolean | undefined;
	/** Who the keys go to, shown at the start of the bar. */
	target?: string;
	words?: WordSource;
	onImage?: () => void;
	uploading?: boolean;
	mode: DockedMode;
	onModeChange: (mode: DockedMode) => void;
	onFloat: () => void;
	onHide: () => void;
	/** What the keyboard holds in the "input" mode. */
	textInput: ReactNode;
	/** Changes with the pane or its agent: a word typed on the last line is not on this one. */
	resetKey?: string;
	/** Above the walkthrough's overlay, while it is showing the keyboard. */
	raised?: boolean;
	containerRef?: (el: HTMLDivElement | null) => void;
	/** Drawn at the right under the panes: the band is shortened to its width. */
	side?: boolean;
	/** The right placement is chosen, whether or not it could be drawn as one. */
	sideChosen?: boolean;
	/** The width at the right, when the layout has measured one. */
	sideWidth?: number;
	onSide?: () => void;
	/** PROTOTYPE (#978): draw the band here, beside the keys, instead of above them. */
	bandTarget?: HTMLElement | null;
	/** PROTOTYPE (#978): the column's whole height, with the text field above the band. */
	tall?: boolean;
}

// The band at the right is narrower than the keys need it to be at full size.
const CompactBand = createContext(false);

const CHIP =
	"shrink-0 h-[44px] rounded-lg border border-th-border bg-th-surface-hover text-th-text-soft font-mono text-[12.5px] font-medium whitespace-nowrap select-none touch-none";
const KEY =
	"relative min-w-0 h-[46px] rounded-[7px] grid place-items-center select-none touch-none shadow-[0_1px_0_rgba(0,0,0,0.35)] transition-colors";
const KEY_CHAR = "bg-th-surface-active text-th-text font-mono text-[17px] font-medium";
const KEY_FN = "bg-th-surface-hover text-th-text-soft text-[12.5px] font-semibold";

function Chip({
	children,
	onPress,
	danger,
	label,
	active,
}: {
	children: ReactNode;
	onPress: () => void;
	danger?: boolean;
	label?: string;
	active?: boolean;
}) {
	// Fires on release, and a finger slid off cancels: ^C sits among the others.
	const { down, handlers } = usePressable((dir) => {
		if (dir === 0) onPress();
	});
	const compact = useContext(CompactBand);
	return (
		<button
			type="button"
			tabIndex={-1}
			aria-label={label}
			aria-pressed={active}
			className={`${CHIP} ${compact ? "min-w-[40px] px-2" : "min-w-[44px] px-3"} ${down ? "brightness-125" : ""} ${
				danger ? "!text-th-error !border-th-error/40" : ""
			} ${active ? "!bg-th-surface-active !text-th-text" : ""}`}
			{...handlers}
		>
			{children}
		</button>
	);
}

function Key({
	k,
	shift,
	latch,
	onPress,
	onDown,
	onCancel,
}: {
	k: QwertyKey;
	shift: boolean;
	latch?: Latch;
	onPress: () => void;
	onDown?: () => void;
	onCancel?: () => void;
}) {
	const { t } = useTranslation();
	// A finger that slides while typing still means the key it went down on.
	const { down, handlers } = usePressable(
		() => onPress(),
		undefined,
		!!k.repeat,
		onDown,
		onCancel,
	);
	const isChar = !!k.char;
	const label = isChar
		? shift
			? (k.shifted ?? k.char?.toUpperCase())
			: k.char
		: k.label;
	const icon =
		k.named === "backspace" ? (
			<Delete className="w-5 h-5" strokeWidth={1.7} />
		) : k.named === "enter" ? (
			<CornerDownLeft className="w-5 h-5" strokeWidth={1.7} />
		) : null;
	const aria =
		k.named === "space"
			? t("softKeyboard.space")
			: k.named === "backspace"
				? t("softKeyboard.backspace")
				: k.named === "enter"
					? t("softKeyboard.enter")
					: undefined;
	return (
		<button
			type="button"
			tabIndex={-1}
			aria-label={aria}
			aria-pressed={latch ? (latch === "locked" ? true : latch === "once" ? "mixed" : false) : undefined}
			data-key={k.id}
			className={`${KEY} ${isChar ? KEY_CHAR : KEY_FN} ${down ? "brightness-125" : ""} ${
				latch === "locked" ? "!bg-th-surface-active !text-th-text" : ""
			}`}
			style={{ flex: k.width ?? 1 }}
			{...handlers}
		>
			{icon ?? label}
			{isChar && k.shifted && !shift && (
				<small className="absolute top-0.5 right-1 text-[9px] leading-none text-th-text-muted">
					{k.shifted}
				</small>
			)}
			{latch && (
				// One lamp lit is the next key only; both lit, kept until pressed again.
				<span aria-hidden className="absolute top-[5px] left-1/2 -translate-x-1/2 flex gap-[3px]">
					{[0, 1].map((i) => (
						<span
							key={i}
							className={`w-3 h-[3px] -skew-x-[14deg] ${
								latch === "locked" || (latch === "once" && i === 0)
									? "bg-th-text shadow-[0_0_6px_var(--color-text)]"
									: "bg-th-text/20"
							}`}
						/>
					))}
				</span>
			)}
		</button>
	);
}

/**
 * The tablet's keyboard under the panes: a full QWERTY whose keys go straight
 * to the focused pane. Ctrl, Alt and Shift apply while held, as on a laptop,
 * and a tap holds one for the next key, a second keeps it, a third lets it
 * go; one lamp lit or two says which.
 */
export function DockedKeyboard({
	onSend,
	target,
	words,
	onImage,
	uploading,
	mode,
	onModeChange,
	onFloat,
	onHide,
	textInput,
	resetKey,
	raised,
	containerRef,
	side,
	sideChosen,
	sideWidth,
	onSide,
	bandTarget,
	tall,
}: DockedKeyboardProps) {
	const { t } = useTranslation();
	const [latches, setLatches] = useState(noLatches);
	const [word, setWord] = useState<PaneWord | null>(null);
	const [candidates, setCandidates] = useState<WordCandidate[]>([]);

	useEffect(() => {
		if (!word) {
			setCandidates([]);
			return;
		}
		if (word.kind === "slash") {
			setCandidates(words?.slash?.(word.typed) ?? []);
			return;
		}
		let current = true;
		words?.at?.(wordQuery(word)).then(
			(found) => current && setCandidates(found),
			() => current && setCandidates([]),
		);
		return () => {
			current = false;
		};
	}, [word, words]);

	// Another pane is another line, and a modifier kept for one shell must not
	// reach an agent as Ctrl+C.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useEffect(() => {
		setWord(null);
		setLatches(noLatches());
	}, [resetKey]);

	// Text sent from the field does not go through the word: it ends there.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the mode changing is the trigger
	useEffect(() => setWord(null), [mode]);

	const send = (data: string) => {
		if (!data) return;
		if (onSend(data) === false) return;
		setWord((w) => (w ? followKey(w, data) : w));
	};

	const press = (k: QwertyKey) => {
		if (k.modifier) {
			const m = k.modifier;
			setLatches((l) => modifierUp(l, m));
			return;
		}
		const key = k.named ? { named: k.named } : { char: k.char ?? "", shifted: k.shifted };
		send(keySequence(key, activeModifiers(latches)));
		setLatches(afterKey);
	};

	/** A bar key sends its own sequence, and still spends a modifier held for the next key. */
	const sendChip = (data: string) => {
		send(data);
		setLatches(afterKey);
	};

	const begin = (kind: PaneWord["kind"]) => {
		const started = startWord(kind, kind === "at" && !!words?.atIsPlain);
		if (started.send && onSend(started.send) === false) return;
		setWord(started.word);
	};

	const pick = (c: WordCandidate) => {
		if (!word) return;
		const picked = pickCandidate(word, c);
		if (onSend(picked.send) === false) return;
		setWord(picked.word);
	};

	const shift = latches.shift.latch !== "off";

	// Short labels where the band shares the keys' width.
	const compact = !!side && !bandTarget;
	const gap = compact ? "gap-1" : "gap-1.5";
	const band = (
		<CompactBand.Provider value={compact}>
		<div className={bandTarget ? "flex flex-wrap content-start items-center gap-2 min-w-0" : `flex items-center ${gap} mb-1.5 min-w-0`}>
			<div className={bandTarget ? "flex flex-wrap items-center gap-2 w-full" : `flex items-center ${gap} flex-1 min-w-0 overflow-x-auto [scrollbar-width:none]`}>
				{word ? (
					<>
						<span className="shrink-0 font-mono text-[11.5px] text-th-text-muted mr-1">
							{word.kind === "slash" ? t("softKeyboard.afterSlash") : t("softKeyboard.afterAt")}
						</span>
						{candidates.map((c) => (
							<Chip key={c.label} onPress={() => pick(c)}>
								{c.label}
							</Chip>
						))}
						<Chip label={t("softKeyboard.closeWord")} onPress={() => setWord(null)}>
							<X className="w-4 h-4" />
						</Chip>
					</>
				) : (
					<>
						{target && !compact && (
							<span className="shrink-0 font-mono text-[11.5px] text-th-text-muted mr-1">
								{t("softKeyboard.to", { name: target })}
							</span>
						)}
						<Chip label={t("softKeyboard.modeChip")} onPress={() => sendChip("\x1b[Z")}>
							{compact ? "⇧Tab" : `⇧Tab ${t("softKeyboard.modeChip")}`}
						</Chip>
						<Chip danger onPress={() => sendChip("\x03")}>
							^C
						</Chip>
						<Chip onPress={() => sendChip("\x12")}>^R</Chip>
						<Chip onPress={() => sendChip("\x0f")}>^O</Chip>
						{words?.slash && mode === "keyboard" && (
							<Chip label={t("softKeyboard.commands")} onPress={() => begin("slash")}>
								{compact ? "/" : `/ ${t("softKeyboard.commands")}`}
							</Chip>
						)}
						{words?.at && mode === "keyboard" && (
							<Chip label={t("softKeyboard.file")} onPress={() => begin("at")}>
								{compact ? "@" : `@ ${t("softKeyboard.file")}`}
							</Chip>
						)}
						{onImage && (
							<Chip
								label={t("softKeyboard.image")}
								onPress={() => {
									if (uploading) return;
									// The path goes in as a paste the word does not follow.
									setWord(null);
									onImage();
								}}
							>
								{uploading ? "…" : compact ? <ImagePlus className="w-4 h-4" /> : `+ ${t("softKeyboard.image")}`}
							</Chip>
						)}
					</>
				)}
			</div>
			<Chip
				label={mode === "input" ? t("softKeyboard.keys") : t("softKeyboard.input")}
				active={mode === "input"}
				onPress={() => onModeChange(mode === "input" ? "keyboard" : "input")}
			>
				{compact ? (
					mode === "input" ? (
						<Keyboard className="w-4 h-4" />
					) : (
						<TextCursorInput className="w-4 h-4" />
					)
				) : mode === "input" ? (
					t("softKeyboard.keys")
				) : (
					t("softKeyboard.input")
				)}
			</Chip>
			{onSide && (
				// Named for what it does: full width from the right, and back.
				<Chip
					label={side ? t("softKeyboard.fullWidth") : t("softKeyboard.right")}
					active={sideChosen && !side}
					onPress={onSide}
				>
					{compact ? (
						<PanelBottom className="w-4 h-4" />
					) : side ? (
						t("softKeyboard.fullWidth")
					) : (
						t("softKeyboard.right")
					)}
				</Chip>
			)}
			<Chip label={t("softKeyboard.float")} onPress={onFloat}>
				{compact ? <PictureInPicture2 className="w-4 h-4" /> : t("softKeyboard.float")}
			</Chip>
			<Chip label={t("softKeyboard.hide")} onPress={onHide}>
				{compact ? <KeyboardOff className="w-4 h-4" /> : t("softKeyboard.hide")}
			</Chip>
		</div>
		</CompactBand.Provider>
	);

	return (
		<div
			ref={containerRef}
			data-docked-keyboard={side ? "right" : "full"}
			className={`shrink-0 border-t border-th-border bg-th-bg px-2.5 pt-1.5 pb-2.5 ${
				side
					? `absolute right-0 bottom-0 border-l rounded-tl-lg ${raised ? "z-[10002]" : "z-20"} ${
							tall ? "top-0 flex flex-col justify-end border-t-0 rounded-none" : ""
						}`
					: raised
						? "relative z-[10002]"
						: ""
			}`}
			// Until the column is measured, the same rule as rightKeyboardWidth.
			style={side ? { width: sideWidth ?? "max(560px, 50%)", maxWidth: "100%" } : undefined}
		>
			{tall && mode === "keyboard" && <div className="flex-1 min-h-0 flex flex-col justify-end pb-2">{textInput}</div>}
			{bandTarget ? createPortal(band, bandTarget) : band}
			{mode === "input" ? (
				<div className="w-full max-w-[1000px] mx-auto">{textInput}</div>
			) : (
				<div className="flex flex-col gap-1.5 w-full max-w-[1000px] mx-auto">
					{QWERTY_ROWS.map((row) => (
						<div key={row[0].id} className="flex gap-1.5">
							{row.map((k) => (
								<Key
									key={k.id}
									k={k}
									shift={shift}
									latch={k.modifier ? latches[k.modifier].latch : undefined}
									onPress={() => press(k)}
									onDown={
										k.modifier
											? () => {
													const m = k.modifier;
													if (m) setLatches((l) => modifierDown(l, m));
												}
											: undefined
									}
									onCancel={
										k.modifier
											? () => {
													const m = k.modifier;
													if (m) setLatches((l) => modifierCancel(l, m));
												}
											: undefined
									}
								/>
							))}
						</div>
					))}
				</div>
			)}
		</div>
	);
}
