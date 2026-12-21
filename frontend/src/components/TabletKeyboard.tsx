import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { DockedKeyboard } from "../keyboard/DockedKeyboard";
import { DockedSlot } from "../keyboard/DockedSlot";
import { KEYBOARD_SIZES, setKeyboardSpot, useKeyboardSize, useKeyboardSpot } from "../keyboard/placement";
import { type KeyboardPane, usePaneWordSource } from "../keyboard/word-candidates";
import { storageKey } from "../utils/app-storage";
import { TerminalTextInput } from "./TerminalTextInput";

type TabletInputMode = "keyboard" | "input";

export interface TabletKeyboardRef {
	setInputText: (text: string) => void;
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
	/** The room it may sit in (see DockedSlot), once measured. */
	region: { width: number; height: number } | null;
	/** Above or below the panes rather than over them (see DockedSlot). */
	inFlow?: boolean;
	/** The keyboard's element, for measuring what it covers. */
	dockedRef?: (el: HTMLDivElement | null) => void;
}

/** The tablet's keyboard, over the panes at the place this device chose. */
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
			region,
			inFlow,
			dockedRef,
		},
		ref,
	) {
		const spot = useKeyboardSpot();
		const size = useKeyboardSize();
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
		const docked = visible && mode === "keyboard";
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

		return (
			<DockedSlot
				spot={spot}
				scale={KEYBOARD_SIZES[size]}
				region={region}
				inFlow={inFlow}
				raised={elevated}
				containerRef={dockedRef}
				onSpot={setKeyboardSpot}
			>
				<DockedKeyboard
					onSend={onSend}
					words={words}
					onImage={onFilePicker}
					uploading={isUploading}
					mode={mode}
					onModeChange={changeMode}
					onHide={onClose}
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
			</DockedSlot>
		);
	},
);
