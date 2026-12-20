import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_PROVIDERS } from "../../../shared/types";
import { DockedKeyboard } from "../keyboard/DockedKeyboard";
import { type KeyboardPane, usePaneWordSource } from "../keyboard/word-candidates";
import { storageKey } from "../utils/app-storage";
import { FloatingKeyboard, type TabletInputMode } from "./FloatingKeyboard";
import { TerminalTextInput } from "./TerminalTextInput";

export interface TabletKeyboardRef {
	setInputText: (text: string) => void;
}

/**
 * Under the panes at full width, under them at the right (the panes beside it
 * reach the bottom), or floating over them.
 */
export type KeyboardPlacement = "docked" | "right" | "floating";

const PLACEMENT_KEY = storageKey("tablet-keyboard-placement");
const PLACEMENTS: readonly KeyboardPlacement[] = ["docked", "right", "floating"];

/** The placement this device last chose. */
export function loadKeyboardPlacement(): KeyboardPlacement {
	return load(PLACEMENT_KEY, PLACEMENTS, "docked");
}

export function saveKeyboardPlacement(placement: KeyboardPlacement) {
	save(PLACEMENT_KEY, placement);
}

/**
 * The right-hand keyboard's width in a column `columnWidth` wide: half of it,
 * within one hand's reach of the keys and never narrower than the band needs.
 */
export function rightKeyboardWidth(columnWidth: number): number {
	return Math.min(columnWidth, Math.max(560, Math.round(columnWidth * 0.5)));
}

const MODE_KEY = storageKey("tablet-keyboard-mode");

function load<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
	try {
		const saved = localStorage.getItem(key) as T | null;
		return saved && allowed.includes(saved) ? saved : fallback;
	} catch {
		return fallback;
	}
}

function save(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Kept for this page at least.
	}
}

interface TabletKeyboardProps {
	visible: boolean;
	onClose: () => void;
	onSend: (data: string) => boolean | undefined;
	onFilePicker?: () => void;
	isUploading?: boolean;
	elevated?: boolean;
	sessionId?: string;
	peerId?: string;
	/** The pane the keys go to, once the session list has described it. */
	pane?: KeyboardPane;
	placement: KeyboardPlacement;
	onPlacementChange: (placement: KeyboardPlacement) => void;
	/**
	 * Whether the right placement is drawn as one. When a pane under it would be
	 * left too short, it is drawn under the panes at full width instead, and the
	 * choice is kept for when the panes are laid out otherwise.
	 */
	rightFits?: boolean;
	/** Its width at the right, in pixels, once the column has been measured. */
	rightWidth?: number;
	/** The keyboard's element while it sits under the panes, for measuring it. */
	dockedRef?: (el: HTMLDivElement | null) => void;
	/** PROTOTYPE (#978): where the band goes instead of above the keys. */
	bandTarget?: HTMLElement | null;
	/** PROTOTYPE (#978): the keyboard takes the column's whole height. */
	tall?: boolean;
}

/**
 * The tablet's keyboard, under the panes (which shrink to make room) or
 * floating over them. Both show the same mode and the same unsent text, so
 * moving it loses nothing.
 */
export const TabletKeyboard = forwardRef<TabletKeyboardRef, TabletKeyboardProps>(
	function TabletKeyboard(
		{
			visible,
			onClose,
			onSend,
			onFilePicker,
			isUploading,
			elevated,
			sessionId,
			peerId,
			pane,
			placement,
			onPlacementChange,
			rightFits = true,
			rightWidth,
			dockedRef,
			bandTarget,
			tall,
		},
		ref,
	) {
		const { t } = useTranslation();
		const [mode, setMode] = useState<TabletInputMode>(() =>
			// The text field, as before: the keys type no Japanese.
			load(MODE_KEY, ["keyboard", "input"], "input"),
		);
		const [text, setText] = useState("");
		const inputRef = useRef<HTMLTextAreaElement>(null);

		useEffect(() => save(MODE_KEY, mode), [mode]);

		const changeMode = useCallback((next: TabletInputMode) => {
			setMode(next);
			if (next === "input") setTimeout(() => inputRef.current?.focus(), 50);
		}, []);

		useImperativeHandle(
			ref,
			() => ({
				setInputText: (value: string) => {
					setText(value);
					changeMode("input");
					setTimeout(() => inputRef.current?.focus(), 100);
				},
			}),
			[changeMode],
		);

		// A key typed on a hardware keyboard into a pane: the keys under the panes are
		// in the way, so they step aside, as the phone's keyboard does. The header's
		// keyboard button brings them back. Only keys aimed at a terminal count, and
		// not while the viewport is cut short, which is the system keyboard's doing.
		// The text field is where a hardware keyboard types Japanese: it stays.
		const docked = visible && placement !== "floating" && mode === "keyboard";
		const closeRef = useRef(onClose);
		closeRef.current = onClose;
		useEffect(() => {
			if (!docked) return;
			const onKey = (e: KeyboardEvent) => {
				if (!e.isTrusted || e.isComposing || e.key === "Unidentified") return;
				// A modifier alone types nothing.
				if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
				const el = e.target as Element | null;
				if (!el?.classList?.contains("xterm-helper-textarea")) return;
				const vv = window.visualViewport;
				if (vv && vv.height < window.innerHeight * 0.75) return;
				closeRef.current();
			};
			window.addEventListener("keydown", onKey, true);
			return () => window.removeEventListener("keydown", onKey, true);
		}, [docked]);

		const words = usePaneWordSource({
			sessionId: sessionId ?? "",
			blockId: pane?.blockId,
			peerId,
			agent: pane?.agent,
			cwd: pane?.cwd,
			quick: !!pane,
		});

		if (!visible) return null;

		if (placement === "floating") {
			return (
				<FloatingKeyboard
					visible
					onClose={onClose}
					onSend={onSend}
					onFilePicker={onFilePicker}
					isUploading={isUploading}
					elevated={elevated}
					inputMode={mode}
					onInputModeChange={changeMode}
					text={text}
					onTextChange={setText}
					inputRef={inputRef}
					onDock={() => onPlacementChange("docked")}
				/>
			);
		}

		const target = pane
			? pane.agent
				? AGENT_PROVIDERS[pane.agent].displayName
				: t("softKeyboard.shell")
			: undefined;

		return (
			<DockedKeyboard
				containerRef={dockedRef}
				side={placement === "right" && rightFits}
				sideChosen={placement === "right"}
				sideWidth={rightWidth}
				bandTarget={bandTarget}
				tall={tall}
				onSide={() => onPlacementChange(placement === "right" ? "docked" : "right")}
				onSend={onSend}
				target={target}
				words={words}
				onImage={onFilePicker}
				uploading={isUploading}
				mode={mode}
				onModeChange={changeMode}
				onFloat={() => onPlacementChange("floating")}
				onHide={onClose}
				raised={elevated}
				resetKey={`${sessionId ?? ""}:${pane?.blockId ?? ""}:${pane?.agent ?? ""}`}
				textInput={
					<TerminalTextInput
						value={text}
						onChange={setText}
						onSend={onSend}
						onFilePicker={onFilePicker}
						inputRef={inputRef}
						maxRows={4}
					/>
				}
			/>
		);
	},
);
