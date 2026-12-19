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

type Placement = "docked" | "floating";

const PLACEMENT_KEY = storageKey("tablet-keyboard-placement");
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
}

/**
 * The tablet's keyboard, under the panes (which shrink to make room) or
 * floating over them. Both show the same mode and the same unsent text, so
 * moving it loses nothing.
 */
export const TabletKeyboard = forwardRef<TabletKeyboardRef, TabletKeyboardProps>(
	function TabletKeyboard(
		{ visible, onClose, onSend, onFilePicker, isUploading, elevated, sessionId, peerId, pane },
		ref,
	) {
		const { t } = useTranslation();
		const [placement, setPlacement] = useState<Placement>(() =>
			load(PLACEMENT_KEY, ["docked", "floating"], "docked"),
		);
		const [mode, setMode] = useState<TabletInputMode>(() =>
			load(MODE_KEY, ["keyboard", "input"], "keyboard"),
		);
		const [text, setText] = useState("");
		const inputRef = useRef<HTMLTextAreaElement>(null);

		useEffect(() => save(PLACEMENT_KEY, placement), [placement]);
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
					onDock={() => setPlacement("docked")}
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
				onSend={onSend}
				target={target}
				words={words}
				onImage={onFilePicker}
				uploading={isUploading}
				mode={mode}
				onModeChange={changeMode}
				onFloat={() => setPlacement("floating")}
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
