import type { Terminal } from "@xterm/xterm";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

interface PreeditOverlayProps {
	terminalRef: React.RefObject<Terminal | null>;
	containerRef: React.RefObject<HTMLDivElement | null>;
	/** The word Hrdle's keyboard is composing for this pane; empty draws nothing. */
	text: string;
}

/** The cursor's cell in client pixels, and where its row ends. */
interface CursorBox {
	left: number;
	top: number;
	width: number;
	height: number;
	right: number;
}

/** What the cell renderer offers in place of xterm.js's buffer and render events. */
interface CellCursor {
	cursorBox(): CursorBox | null;
	onFrame(fn: () => void): { dispose(): void };
}

function isCellTerm(term: unknown): term is CellCursor {
	return typeof (term as CellCursor).cursorBox === "function";
}

function cursorBox(term: Terminal, container: HTMLElement): CursorBox | null {
	if (isCellTerm(term)) return term.cursorBox();
	// biome-ignore lint/suspicious/noExplicitAny: xterm.js exposes cell dimensions via undocumented _core API
	const core = (term as any)._core;
	const w: number | undefined = core?._renderService?.dimensions?.css?.cell?.width;
	const h: number | undefined = core?._renderService?.dimensions?.css?.cell?.height;
	const screen = container.querySelector(".xterm-screen");
	if (!w || !h || !screen) return null;
	const r = screen.getBoundingClientRect();
	const buf = term.buffer.active;
	const x = buf.cursorX;
	const y = buf.cursorY;
	return { left: r.left + x * w, top: r.top + y * h, width: w, height: h, right: r.left + term.cols * w };
}

function onFrame(term: Terminal, fn: () => void): () => void {
	if (isCellTerm(term)) {
		const sub = term.onFrame(fn);
		return () => sub.dispose();
	}
	const a = term.onRender(fn);
	const b = term.onCursorMove(fn);
	return () => {
		a.dispose();
		b.dispose();
	};
}

interface Placement {
	left: number;
	top: number;
	height: number;
	maxWidth: number;
}

/**
 * The word being composed, drawn where it will land: at the pane's cursor,
 * over the cell it will be written into, as a terminal's own IME shows it.
 * Agents that draw a cursor of their own still leave the real one at their
 * caret, which is where an IME is expected to draw.
 */
export const PreeditOverlay = memo(function PreeditOverlay({
	terminalRef,
	containerRef,
	text,
}: PreeditOverlayProps) {
	const [place, setPlace] = useState<Placement | null>(null);
	const [tick, setTick] = useState(0);
	const spanRef = useRef<HTMLSpanElement>(null);

	// Each frame written to the pane can move its cursor.
	useEffect(() => {
		const term = terminalRef.current;
		if (!term || !text) return;
		return onFrame(term, () => setTick((n) => n + 1));
	}, [terminalRef, text]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the tick is the cue to measure again
	useLayoutEffect(() => {
		const term = terminalRef.current;
		const container = containerRef.current;
		const box = term && container && text ? cursorBox(term, container) : null;
		if (!box || !container) {
			setPlace(null);
			return;
		}
		// Placed in the overlay's own box, which can be scaled (a pinch zoom on
		// the pane): client pixels are turned back into its unscaled ones.
		const parent = (spanRef.current?.offsetParent as HTMLElement | null) ?? container;
		const pr = parent.getBoundingClientRect();
		const scale = parent.offsetWidth > 0 ? pr.width / parent.offsetWidth : 1;
		const rowStart = Math.max(pr.left, container.getBoundingClientRect().left);
		const wanted = (spanRef.current?.offsetWidth ?? 0) * scale;
		// A word longer than the rest of the row is moved left rather than cut.
		const left = Math.max(rowStart, Math.min(box.left, box.right - wanted));
		setPlace({
			left: (left - pr.left) / scale,
			top: (box.top - pr.top) / scale,
			height: box.height / scale,
			maxWidth: (box.right - rowStart) / scale,
		});
	}, [terminalRef, containerRef, text, tick]);

	if (!text) return null;
	return (
		<span
			ref={spanRef}
			data-testid="preedit"
			aria-hidden="true"
			className="pointer-events-none absolute z-20 whitespace-pre bg-th-bg text-th-text overflow-hidden shadow-[inset_0_-2px_0_currentColor]"
			style={
				place
					? {
							left: place.left,
							top: place.top,
							height: place.height,
							lineHeight: `${place.height}px`,
							// Full-width characters are two cells wide: the cell's height sets the size.
							fontSize: place.height * 0.78,
							maxWidth: place.maxWidth,
						}
					: { visibility: "hidden" }
			}
		>
			{text}
		</span>
	);
});
