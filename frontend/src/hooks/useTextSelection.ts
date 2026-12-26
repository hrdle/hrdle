import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HOLD_MS } from "../keyboard/put-away";
import { selectingIn } from "../utils/chat-follow";
import { copyText } from "../utils/clipboard";
import { charBox, isBefore, laidOutText, pointAt, type TextPoint, wordAround } from "../utils/text-range";

const HIGHLIGHT = "hrdle-text";
/** A finger wanders this far while it rests, in px. */
const WANDER_PX = 8;
/** This near to the list's edge, in px, a finger that is selecting scrolls it. */
const EDGE_PX = 56;
const EDGE_STEP_PX = 9;
const FEEDBACK_MS = 1500;

export type Edge = "start" | "end";
type Ends = Record<Edge, TextPoint>;

export interface TextSelection {
	text: string;
	/** The first row and the last with some of it, which must stay rendered for it to be copied whole. */
	rows: [number, number];
}

const rowOf = ({ node }: TextPoint) => Number(node.parentElement?.closest<HTMLElement>("[data-index]")?.dataset.index ?? -1);

/**
 * Selecting the list's text by holding a finger on it, as in the terminal,
 * with the system's own selecting turned off. The page's selection still holds
 * it: that is what keeps the list and the keyboard where they are meanwhile.
 */
export function useTextSelection(listRef: RefObject<HTMLElement | null>, enabled: boolean) {
	const { t } = useTranslation();
	const [selection, setSelection] = useState<TextSelection | null>(null);
	const [feedback, setFeedback] = useState<string | null>(null);
	const ends = useRef<Ends | null>(null);
	const painted = useRef<Highlight | null>(null);
	/** Where the finger is, and what to do with the place in the text there. */
	const drag = useRef<{ x: number; y: number; to: (at: TextPoint) => void } | null>(null);

	const select = useCallback((next: Ends) => {
		const now = ends.current;
		if (now && (["start", "end"] as const).every((e) => now[e].node === next[e].node && now[e].offset === next[e].offset)) return;
		ends.current = next;
		const { start, end } = next;
		document.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
		const range = document.createRange();
		range.setStart(start.node, start.offset);
		range.setEnd(end.node, end.offset);
		painted.current = new Highlight(range);
		CSS.highlights.set(HIGHLIGHT, painted.current);
		setSelection({ text: laidOutText(range), rows: [rowOf(start), rowOf(end)] });
	}, []);

	const leave = useCallback(() => {
		if (!ends.current) return;
		ends.current = null;
		drag.current = null;
		// Another list may have painted its own since.
		if (CSS.highlights.get(HIGHLIGHT) === painted.current) CSS.highlights.delete(HIGHLIGHT);
		if (listRef.current && selectingIn(listRef.current)) document.getSelection()?.removeAllRanges();
		setSelection(null);
	}, [listRef]);

	const follow = useCallback(() => {
		const list = listRef.current;
		if (!list || !drag.current) return;
		const at = pointAt(list, drag.current.x, drag.current.y);
		if (at) drag.current.to(at);
	}, [listRef]);

	// Rows above it can be read in, which moves the numbers of its own.
	const on = !!selection;
	useEffect(() => {
		if (!on) return;
		let frame = 0;
		const tick = () => {
			frame = requestAnimationFrame(tick);
			const list = listRef.current;
			if (!list || !ends.current) return;
			if (!ends.current.start.node.isConnected || !ends.current.end.node.isConnected) return leave();
			const rows: [number, number] = [rowOf(ends.current.start), rowOf(ends.current.end)];
			setSelection((s) => (s && (s.rows[0] !== rows[0] || s.rows[1] !== rows[1]) ? { ...s, rows } : s));
			if (!drag.current) return;
			const { top, bottom } = list.getBoundingClientRect();
			const by = drag.current.y < top + EDGE_PX ? -EDGE_STEP_PX : drag.current.y > bottom - EDGE_PX ? EDGE_STEP_PX : 0;
			if (!by) return;
			list.scrollTop += by;
			follow();
		};
		frame = requestAnimationFrame(tick);
		// The list lets go of the selection to follow a reply, and a field takes it.
		const onChange = () => {
			if (listRef.current && !selectingIn(listRef.current)) leave();
		};
		document.addEventListener("selectionchange", onChange);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("selectionchange", onChange);
		};
	}, [on, listRef, leave, follow]);
	useEffect(() => leave, [leave]);

	useEffect(() => {
		const list = listRef.current;
		if (!list || !enabled) return;
		let hold: number | null = null;
		let from: { x: number; y: number } | null = null;
		const letGo = () => {
			if (hold !== null) clearTimeout(hold);
			hold = null;
		};
		const begin = (x: number, y: number) => {
			const near = pointAt(list, x, y);
			if (!near) return;
			// The caret nearest the finger can be past the character under it.
			const past = charBox(near, "before");
			const index = near.offset > 0 && x >= past.left && x < past.right && y < past.bottom ? near.offset - 1 : near.offset;
			const box = charBox({ node: near.node, offset: index }, "after");
			if (y < box.top - box.height || y > box.bottom + box.height) return;
			const [a, b] = wordAround(near.node.data, Math.min(index, near.node.length - 1));
			const word: Ends = { start: { node: near.node, offset: a }, end: { node: near.node, offset: b } };
			ends.current = null;
			drag.current = {
				x,
				y,
				to: (at) => select({ start: isBefore(at, word.start) ? at : word.start, end: isBefore(word.end, at) ? at : word.end }),
			};
			select(word);
			navigator.vibrate?.(30);
		};
		const onStart = (e: TouchEvent) => {
			letGo();
			from = null;
			drag.current = null;
			if (e.touches.length !== 1) return;
			const { clientX: x, clientY: y } = e.touches[0];
			from = { x, y };
			// What a held finger does to these is their own.
			if ((e.target as Element).closest("a[href], button, input, textarea, video, audio, iframe, img, [role='button']")) return;
			hold = window.setTimeout(() => begin(x, y), HOLD_MS);
		};
		const onMove = (e: TouchEvent) => {
			const { clientX: x, clientY: y } = e.touches[0];
			if (drag.current) {
				e.preventDefault();
				[drag.current.x, drag.current.y] = [x, y];
				follow();
			} else if (from && Math.hypot(x - from.x, y - from.y) > WANDER_PX) {
				letGo();
				from = null;
			}
		};
		const onEnd = (e: TouchEvent) => {
			letGo();
			if (drag.current) {
				drag.current = null;
				e.preventDefault();
			} else if (from && ends.current) {
				// A tap lets go of it and does nothing else; scrolling keeps it.
				e.preventDefault();
				leave();
			}
			from = null;
		};
		const onCancel = () => {
			letGo();
			drag.current = null;
			from = null;
		};
		const onMenu = (e: Event) => {
			if (ends.current || hold !== null) e.preventDefault();
		};
		list.addEventListener("touchstart", onStart, { passive: true });
		list.addEventListener("touchmove", onMove, { passive: false });
		list.addEventListener("touchend", onEnd, { passive: false });
		list.addEventListener("touchcancel", onCancel);
		list.addEventListener("contextmenu", onMenu);
		return () => {
			letGo();
			list.removeEventListener("touchstart", onStart);
			list.removeEventListener("touchmove", onMove);
			list.removeEventListener("touchend", onEnd);
			list.removeEventListener("touchcancel", onCancel);
			list.removeEventListener("contextmenu", onMenu);
		};
	}, [listRef, enabled, select, leave, follow]);

	/** Moves one end with the finger that is on its handle, as far as the other end. */
	const dragHandle = useCallback(
		(e: React.TouchEvent, edge: Edge) => {
			const now = ends.current;
			if (!now) return;
			const box = charBox(now[edge], edge === "start" ? "after" : "before");
			const finger = e.touches[0];
			// The text it stands for is beside the handle, not under the finger.
			const dx = (edge === "start" ? box.left + 1 : box.right - 1) - finger.clientX;
			const dy = (box.top + box.bottom) / 2 - finger.clientY;
			drag.current = {
				x: finger.clientX + dx,
				y: finger.clientY + dy,
				to: (at) => {
					const { start, end } = ends.current ?? now;
					if (edge === "start" ? isBefore(at, end) : isBefore(start, at)) select({ start, end, [edge]: at });
				},
			};
			const onMove = (ev: TouchEvent) => {
				ev.preventDefault();
				if (!drag.current) return;
				[drag.current.x, drag.current.y] = [ev.touches[0].clientX + dx, ev.touches[0].clientY + dy];
				follow();
			};
			const onEnd = () => {
				drag.current = null;
				document.removeEventListener("touchmove", onMove);
				document.removeEventListener("touchend", onEnd);
				document.removeEventListener("touchcancel", onEnd);
			};
			document.addEventListener("touchmove", onMove, { passive: false });
			document.addEventListener("touchend", onEnd);
			document.addEventListener("touchcancel", onEnd);
		},
		[select, follow],
	);

	const copy = useCallback(() => {
		const text = selection?.text;
		leave();
		if (!text) return;
		void copyText(text).then((ok) => {
			setFeedback(t(ok ? "url.copied" : "conversation.copyFailed"));
			setTimeout(() => setFeedback(null), FEEDBACK_MS);
		});
	}, [selection, leave, t]);

	/** Where the two ends are on the screen now. */
	const boxes = useCallback(
		() => ends.current && { start: charBox(ends.current.start, "after"), end: charBox(ends.current.end, "before") },
		[],
	);

	return { selection, feedback, boxes, dragging: () => !!drag.current, dragHandle, copy, cancel: leave };
}
