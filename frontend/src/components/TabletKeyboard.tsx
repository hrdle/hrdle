import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { DockedSlot } from "../keyboard/DockedSlot";
import { PaneKeyboard, usePaneLine } from "../keyboard/PaneKeyboard";
import { keyboardBaseHeight, KEYBOARD_SIZES, setKeyboardSpot, useKeyboardSize, useKeyboardSpot } from "../keyboard/placement";
import type { PutAway } from "../keyboard/put-away";
import type { KeyboardPane } from "../keyboard/word-candidates";
import type { CursorText } from "./pane-term";
import { isPhone } from "../utils/device-type";

export interface TabletKeyboardRef {
	setInputText: (text: string) => void;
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
	/** The word being composed, for the pane's terminal to draw at its cursor. */
	onReading?: (reading: string) => void;
	/** What that terminal shows either side of its cursor. */
	cursorText: () => CursorText | null;
	/** Hands the pane to the system keyboard, or takes it back. */
	onSystemKeyboard?: (on: boolean) => void;
	/** The room it may sit in (see DockedSlot), once measured. */
	region: { width: number; height: number; offset?: number } | null;
	/** Above or below the panes rather than over them (see DockedSlot). */
	inFlow?: boolean;
	/** What puts it away: a tablet keeps it up as the panes are scrolled, a phone does not. */
	putAway: PutAway;
	/** Set while a chat's field has the slot: its keyboard is drawn into the element this is given. */
	chatHost?: (el: HTMLDivElement | null) => void;
	/** The keyboard's element, for measuring what it covers. */
	dockedRef?: (el: HTMLDivElement | null) => void;
}

/** The largest it is drawn in a column this tall, a phone's held sideways being the short one: the header above it keeps its buttons. */
function fitScale(height: number): number {
	return Math.max(0.5, (height - HEADER_HEIGHT) / keyboardBaseHeight(isPhone()));
}

const HEADER_HEIGHT = 52;

/** The tablet's keyboard, and a phone's held sideways: Hrdle's flick keyboard typing into the pane, at the place this device chose. */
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
			onReading,
			cursorText,
			onSystemKeyboard,
			region,
			inFlow,
			putAway,
			dockedRef,
			chatHost,
		},
		ref,
	) {
		const spot = useKeyboardSpot();
		const size = useKeyboardSize();
		const line = usePaneLine(onSend, cursorText, sessionId, pane?.blockId);

		useImperativeHandle(
			ref,
			() => ({
				setInputText: (value: string) => line.paste(value),
			}),
			[line],
		);

		// A key typed on a hardware keyboard into a pane: the keys over the panes are
		// in the way, so they step aside. The header's keyboard button brings them
		// back. Only keys aimed at a terminal count, and not while the viewport is
		// cut short, which is the system keyboard's doing.
		// Nor once the pane has been handed to the system keyboard: a hardware
		// keyboard's IME works only in the field that hands over, and closing
		// takes the field back.
		const closeRef = useRef(onClose);
		closeRef.current = onClose;
		const systemRef = useRef(false);
		useEffect(() => {
			if (!visible) return;
			const onKey = (e: KeyboardEvent) => {
				if (systemRef.current) return;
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
		}, [visible]);

		if (!visible) return null;

		return (
			<DockedSlot
				spot={spot}
				scale={region ? Math.min(KEYBOARD_SIZES[size], fitScale(region.height)) : KEYBOARD_SIZES[size]}
				region={region}
				inFlow={inFlow}
				raised={elevated}
				containerRef={dockedRef}
				onSpot={setKeyboardSpot}
			>
				{chatHost ? (
					<div ref={chatHost} />
				) : (
					<PaneKeyboard
						line={line}
						sessionId={sessionId}
						peerId={peerId}
						pane={pane}
						onReading={onReading}
						onSystemKeyboard={(on) => {
							systemRef.current = on;
							onSystemKeyboard?.(on);
						}}
						onImage={onFilePicker}
						uploading={isUploading}
						putAway={putAway}
					/>
				)}
			</DockedSlot>
		);
	},
);
