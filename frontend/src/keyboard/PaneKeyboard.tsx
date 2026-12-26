import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PLAIN_SHELL } from "../../../shared/types";
import type { CursorText } from "../components/pane-term";
import { bracketedPaste } from "../utils/terminal-paste";
import { LEFT, RIGHT, paneTarget } from "./key-target";
import { comboOf, controlCombo, countCombo } from "./key-combos";
import type { PutAway } from "./put-away";
import { arrowsKey } from "./arrows-key";
import { type Held, OwnKeyboardReturn, type RowKey, SoftKeyboard } from "./SoftKeyboard";
import { NO_MODIFIERS, type NamedKey, keySequence } from "./terminal-keys";
import { type KeyboardPane, usePaneWordSource } from "./word-candidates";

/** The program drops the line it was on, as a shell does. */
const CTRL_C = "\x03";

export interface PaneLine {
	target: ReturnType<typeof paneTarget>;
	/** Bytes for the pane the keyboard types into. */
	send: (data: string) => void;
	/** Text handed over to be typed (a file's path): pasted into the pane. */
	paste: (text: string) => void;
}

/**
 * The line a keyboard types into, held by the keyboard's place rather than the
 * keyboard: put away and brought back in the middle of a line, it is still in
 * the middle of that line.
 */
export function usePaneLine(
	send: (data: string) => void,
	cursorText: () => CursorText | null,
	sessionId?: string,
	blockId?: string,
): PaneLine {
	const sendRef = useRef(send);
	sendRef.current = send;
	const forward = useCallback((data: string) => sendRef.current(data), []);
	const cursorTextRef = useRef(cursorText);
	cursorTextRef.current = cursorText;
	const target = useMemo(() => paneTarget(forward, () => cursorTextRef.current()), [forward]);
	// Another pane is another line: what was typed into the last one is not before this caret.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useEffect(() => {
		target.lineBroken(true);
	}, [target, sessionId, blockId]);
	return useMemo(
		() => ({
			target,
			send: forward,
			paste: (text: string) => {
				target.lineBroken();
				forward(bracketedPaste(text));
			},
		}),
		[target, forward],
	);
}

interface PaneKeyboardProps {
	line: PaneLine;
	sessionId?: string;
	peerId?: string;
	/** Which pane it types into: decides the first mode and the candidates. */
	pane?: KeyboardPane;
	/** The word being composed, for the terminal to draw at its cursor. */
	onReading?: (reading: string) => void;
	/** Hands the pane to the system keyboard, or takes it back. */
	onSystemKeyboard?: (on: boolean) => void;
	/** Attaches an image, from the chip in the band. */
	onImage?: () => void;
	uploading?: boolean;
	/** Buttons under the keys, as under the chat's (see SoftKeyboard). */
	below?: ReactNode;
	/** What puts it away, for the hint in its band. */
	putAway: PutAway;
}

/**
 * Hrdle's flick keyboard typing straight into a pane, on the phone and the
 * tablet alike. A word is composed here and shown at the pane's cursor; what
 * is committed goes to the pane at once, as a terminal's own IME delivers it.
 */
export function PaneKeyboard({
	line,
	sessionId,
	peerId,
	pane,
	onReading,
	onSystemKeyboard,
	onImage,
	uploading,
	below,
	putAway,
}: PaneKeyboardProps) {
	const { target, send } = line;
	const { t } = useTranslation();
	const [system, setSystem] = useState(false);
	const words = usePaneWordSource({
		sessionId: sessionId ?? "",
		blockId: pane?.blockId,
		peerId,
		agent: pane?.agent,
		cwd: pane?.cwd,
		// Until the session list says which pane this is, it is not taken for a shell.
		quick: !!pane,
	});

	/** A key that is not text: the line it was typed on is no longer known. */
	const key = (data: string, atStart = false) => () => {
		target.lineBroken(atStart);
		send(data);
	};

	const count = (combo: string | null) => {
		// Until the session list says which pane this is, what runs in it is not known.
		if (combo && pane) countCombo({ combo, program: pane.agent ?? PLAIN_SHELL });
	};
	const held = (named: NamedKey) => (mods: Held, again: boolean) => {
		key(keySequence({ named }, { ...NO_MODIFIERS, ...mods }))();
		// Held down, it is used once.
		if (!again) count(comboOf(named, mods));
	};

	const onSystemRef = useRef(onSystemKeyboard);
	onSystemRef.current = onSystemKeyboard;
	// The system keyboard was given one pane: going to another, or putting this
	// keyboard away, takes it back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane changing is the trigger
	useEffect(() => {
		if (!system) return;
		// The word is typed again on the system keyboard, not taken up here later.
		target.takeHeld?.();
		return () => {
			setSystem(false);
			onSystemRef.current?.(false);
		};
	}, [system, sessionId, pane?.blockId]);

	const rowKeys: RowKey[] = [
		{ id: "esc", label: "Esc", onPress: key("\x1b") },
		// In the middle, where a thumb reaches it.
		arrowsKey(t("softKeyboard.arrows"), {
			left: { onPress: key(LEFT), withModifiers: held("left") },
			up: { onPress: key("\x1b[A"), withModifiers: held("up") },
			right: { onPress: key(RIGHT), withModifiers: held("right") },
			down: { onPress: key("\x1b[B"), withModifiers: held("down") },
		}),
		{
			id: "tab",
			name: "Tab",
			label: (
				<span className="inline-flex flex-col items-center leading-none">
					Tab
					<small className="mt-[3px] text-[9.5px] text-th-text-muted">←⇧Tab</small>
				</span>
			),
			onPress: key("\t"),
			withModifiers: held("tab"),
			// Well past a tap that slipped: Shift+Tab changes an agent's permission mode.
			flickPx: 28,
			flicks: [{ face: "⇧Tab", onPress: () => held("tab")({ ctrl: false, shift: true }, false) }],
		},
		{ id: "shift", name: "Shift", label: <span className="text-[17px] leading-none">⇧</span>, latchesShift: true },
	];
	const bandKeys: RowKey[] = onImage
		? [
				{
					id: "image",
					label: uploading ? "…" : `+ ${t("softKeyboard.image")}`,
					onPress: () => {
						if (uploading) return;
						target.lineBroken();
						onImage();
					},
				},
			]
		: [];

	if (system) return <OwnKeyboardReturn onReturn={() => setSystem(false)} />;
	return (
		<SoftKeyboard
			target={target}
			onSubmit={key("\r", true)}
			onSystemKeyboard={() => {
				// In the tap itself: a system keyboard is raised only by one.
				onSystemKeyboard?.(true);
				setSystem(true);
			}}
			onControl={(code, char) => {
				key(code, code === CTRL_C)();
				count(controlCombo(char));
			}}
			rowKeys={rowKeys}
			bandKeys={bandKeys}
			below={below}
			// A shell takes commands and paths, an agent sentences.
			defaultMode={pane && !pane.agent ? "alpha" : "kana"}
			words={words}
			session={sessionId ? { id: sessionId, peerId } : undefined}
			resetKey={`${sessionId ?? ""}:${pane?.blockId ?? ""}`}
			onReading={onReading}
			putAway={putAway}
		/>
	);
}
