import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	followAfterCard,
	followAfterScroll,
	fromEnd,
	movedByReader,
	type ScrollGeometry,
	selectingIn,
	watchingVideo,
} from "../utils/chat-follow";

/** How long after the last touch, wheel or key the list may still be moving on its own. */
const FLING_MS = 1200;

/** How long after a tap on a card a resize of the list is still the tap's doing. */
const CARD_RESIZE_MS = 1000;

/**
 * WebKit on iOS stops a fling dead when the position is written during it, so
 * there the list is put right once it has gone this long without a scroll.
 */
const REST_MS = 250;
/** How often, until then, it is looked at how far off the list is: each look has the browser lay it out. */
const LOOK_MS = 200;
const WRITE_STOPS_FLING =
	typeof navigator !== "undefined" &&
	(/iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 0));

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"]);

const geometry = (el: HTMLElement): ScrollGeometry => ({
	scrollTop: el.scrollTop,
	scrollHeight: el.scrollHeight,
	clientHeight: el.clientHeight,
});

/** What a reader's place is measured by: whole paragraphs, lines of a list, blocks and cards. */
const PLACE_MARKS = "p, li, pre, h1, h2, h3, h4, table, button, [data-index]";

interface Place {
	mark: Element;
	/** From the top of the view, as the reader's own scrolling has left it. */
	y: number;
}

const placeOf = (el: HTMLElement, mark: Element): Place => ({
	mark,
	y: mark.getBoundingClientRect().top - el.getBoundingClientRect().top,
});

/** A picture still to load pushes down what is below its top, so its top is no place to hold. */
const loading = (mark: Element) => [...mark.querySelectorAll("img")].some((img) => !img.complete);

/** The first mark whose top is in view, else the row that fills the view. */
function findPlace(el: HTMLElement): Place | null {
	const view = el.getBoundingClientRect();
	let filling: Element | null = null;
	for (const row of el.querySelectorAll("[data-index]")) {
		const box = row.getBoundingClientRect();
		if (box.bottom <= view.top) continue;
		if (box.top >= view.bottom) break;
		if (box.top >= view.top) return placeOf(el, row);
		filling = row;
		for (const mark of row.querySelectorAll(PLACE_MARKS)) {
			const { top, height } = mark.getBoundingClientRect();
			if (height > 0 && top >= view.top && top < view.bottom && !loading(mark)) return placeOf(el, mark);
		}
	}
	return filling && placeOf(el, filling);
}

/** At the end or not, the reader is not to be moved from a video playing or text they have selected. */
const busyIn = (el: HTMLElement) => watchingVideo(el) || selectingIn(el);

interface FollowEndOptions {
	/** The scrolling list; its first child is the column whose size is watched. */
	listRef: RefObject<HTMLElement | null>;
	rowCount: number;
	/** The last row, to tell rows added at the end from rows read in above. */
	lastKey: unknown;
	/** Whether the list opens at its end. */
	startAtEnd: boolean;
	/** Empty space kept below the last row. */
	bottomSpace: number;
}

/**
 * Keeps a list at its end as it or its view changes size, until the reader
 * moves up; and then keeps what they are reading where it is.
 */
export function useFollowEnd({ listRef, rowCount, lastKey, startAtEnd, bottomSpace }: FollowEndOptions) {
	const following = useRef(startAtEnd);
	const seen = useRef<ScrollGeometry>({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
	/** The position last written by the app or the list library. */
	const written = useRef<number | null>(null);
	const held = useRef(false);
	const lastInput = useRef(Number.NEGATIVE_INFINITY);
	/** What a reader away from the end, or busy at it, has at the top of the view. */
	const place = useRef<Place | null>(null);
	/** The position `place` is good for: what it has moved by since is the reader's doing. */
	const placedAt = useRef(0);
	/** Of a scroll not written here. */
	const lastScroll = useRef(Number.NEGATIVE_INFINITY);
	/** The fraction of a pixel the place is off by, which would add up over a fling. */
	const short = useRef(0);
	const lastLook = useRef(Number.NEGATIVE_INFINITY);
	const restTimer = useRef<number | undefined>(undefined);
	const settleTimer = useRef<number | undefined>(undefined);
	const card = useRef<{ at: number; rowCount: number; box: HTMLElement | null; height: number }>({
		at: Number.NEGATIVE_INFINITY,
		rowCount: 0,
		box: null,
		height: 0,
	});
	const rowCountRef = useRef(rowCount);
	rowCountRef.current = rowCount;
	// New rows arrived while the reader was away from the end.
	const [unseen, setUnseen] = useState(false);

	const cardTapped = useCallback(
		() => performance.now() - card.current.at < CARD_RESIZE_MS && card.current.rowCount === rowCountRef.current,
		[],
	);
	/**
	 * Whether what grew is the card tapped. A button that opens nothing, a copy
	 * button say, can be in a reply that is growing, which is to be followed.
	 */
	const cardOpened = useCallback(() => {
		const { box, height } = card.current;
		return cardTapped() && !!box && (!box.isConnected || box.offsetHeight !== height);
	}, [cardTapped]);

	const byHand = useCallback(() => held.current || performance.now() - lastInput.current < FLING_MS, []);

	/** Whether the position is not to be written yet. */
	const mustRest = useCallback(
		() => WRITE_STOPS_FLING && (held.current || performance.now() - lastScroll.current < REST_MS),
		[],
	);

	const toEnd = useCallback(() => {
		const el = listRef.current;
		if (!el || el.clientHeight === 0) return;
		if (fromEnd(geometry(el)) > 1) {
			el.scrollTop = el.scrollHeight;
			written.current = el.scrollTop;
		}
		placedAt.current = el.scrollTop;
		place.current = null;
		seen.current = geometry(el);
	}, [listRef]);

	/** Whether the reader's place is to be kept: also from a wheel or a finger until the list is heard to move. */
	const staying = useCallback((el: HTMLElement) => !following.current || byHand() || busyIn(el), [byHand]);

	const take = useCallback((el: HTMLElement, mark?: Element) => {
		place.current = mark ? placeOf(el, mark) : findPlace(el);
		placedAt.current = el.scrollTop;
		short.current = 0;
	}, []);

	/**
	 * Put what the reader was reading back where it was. The only thing that
	 * makes up for what grows above it: the browser and the list library each do
	 * so as well, and two of them at once carry the reader off by the same
	 * height again. What the reader has scrolled by takes the place along; what
	 * the browser moved the list by, fitting it to a view that grew, does not.
	 *
	 * False when that has to wait for the list to come to rest. `heard` is given
	 * for a scroll heard of: whether it was the reader's.
	 */
	const keepPlace = useCallback((heard?: boolean): boolean => {
		const el = listRef.current;
		const waits = mustRest();
		const looked = waits && performance.now() - lastLook.current < LOOK_MS;
		if (waits) {
			window.clearTimeout(restTimer.current);
			const rest = held.current ? REST_MS : lastScroll.current + REST_MS - performance.now();
			restTimer.current = window.setTimeout(() => {
				if (el && keepPlaceRef.current() && staying(el)) take(el);
			}, rest);
			// Before anything is read: after a render, that alone is a layout.
			if (looked && heard === undefined) return false;
		}
		if (!el || el.clientHeight === 0 || !staying(el)) return true;
		const at = place.current;
		if (!at?.mark.isConnected) {
			take(el);
			return true;
		}
		if (heard ?? byHand()) {
			const by = el.scrollTop - placedAt.current;
			at.y -= by;
			// Written over below, their move would be heard of as the app's.
			if (by < -1 && fromEnd(geometry(el)) > 1) following.current = false;
		}
		placedAt.current = el.scrollTop;
		if (looked) return false;
		const off = placeOf(el, at.mark).y - at.y;
		short.current = off;
		if (waits) {
			lastLook.current = performance.now();
			take(el);
			if (place.current) place.current.y -= off;
			return false;
		}
		if (Math.abs(off) < 1) return true;
		el.scrollTop += off;
		short.current = 0;
		written.current = el.scrollTop;
		placedAt.current = el.scrollTop;
		return true;
	}, [listRef, byHand, mustRest, staying, take]);
	const keepPlaceRef = useRef(keepPlace);
	keepPlaceRef.current = keepPlace;

	/**
	 * Back to the end if that is where the reader is. Not under a finger or the
	 * fling it left: moving the position then stops the gesture dead on a
	 * phone, so it waits until the list is at rest.
	 */
	const keepRef = useRef<() => void>(() => {});
	const keep = useCallback(() => {
		const el = listRef.current;
		window.clearTimeout(settleTimer.current);
		if (!el || !following.current || busyIn(el)) return;
		if (byHand()) settleTimer.current = window.setTimeout(() => keepRef.current(), FLING_MS);
		else toEnd();
	}, [listRef, byHand, toEnd]);
	keepRef.current = keep;
	useEffect(
		() => () => {
			window.clearTimeout(settleTimer.current);
			window.clearTimeout(restTimer.current);
		},
		[],
	);

	/** After the list changed size, by itself or by a card the reader opened. */
	const listResized = useCallback(() => {
		const el = listRef.current;
		// Before anything is read, as in `keepPlace`.
		if (!following.current && mustRest()) {
			keepPlace();
			return;
		}
		if (!el || el.clientHeight === 0) return;
		if (cardTapped()) {
			following.current = followAfterCard(following.current, geometry(el), bottomSpace);
		} else keep();
		keepPlace();
	}, [listRef, bottomSpace, cardTapped, keep, keepPlace, mustRest]);

	// After every render, before it is painted: the list library renders again
	// for each row it measures, and that is when rows move.
	useLayoutEffect(listResized);

	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		// A touch that never moved leaves no fling behind it.
		let moved = false;
		// Taken before the list first moves: by the time that is heard of,
		// something above may have grown as well. What has grown by now and is
		// not drawn yet would have been followed, so the place is where the end
		// would have it, less what the list has already moved by.
		const ready = () => {
			if (!following.current || busyIn(el)) return;
			// The card's height is not one the end would have been followed by, and
			// the card is the place already.
			if (place.current && cardOpened()) return;
			const moved = el.scrollTop - placedAt.current;
			take(el);
			const last = [...el.querySelectorAll("[data-index]")].at(-1);
			if (!place.current || !last) return;
			const end = el.getBoundingClientRect().bottom - bottomSpace;
			const grown = last.getBoundingClientRect().bottom - end + moved;
			if (grown > 1) place.current.y -= grown;
		};
		const onInput = () => {
			lastInput.current = performance.now();
			ready();
		};
		const onTouchStart = () => {
			held.current = true;
			moved = false;
			ready();
		};
		const onTouchMove = () => {
			moved = true;
		};
		const onTouchEnd = () => {
			held.current = false;
			lastInput.current = moved ? performance.now() : Number.NEGATIVE_INFINITY;
			keepRef.current();
		};
		// A mouse holding the scrollbar, or selecting past the edge. Letting go of
		// a scrollbar sends no pointerup, so the next move without a button ends it.
		const onPointerDown = (e: PointerEvent) => {
			if (e.pointerType !== "mouse") return;
			held.current = true;
			ready();
		};
		const onPointer = (e: PointerEvent) => {
			if (e.pointerType !== "mouse" || !held.current || (e.type === "pointermove" && e.buttons !== 0)) return;
			held.current = false;
			keepRef.current();
		};
		const onKey = (e: KeyboardEvent) => {
			const onList = e.target === document.body || (e.target instanceof Node && el.contains(e.target));
			if (onList && SCROLL_KEYS.has(e.key)) onInput();
		};
		let selecting = selectingIn(el);
		const onSelection = () => {
			const was = selecting;
			selecting = selectingIn(el);
			if (was && !selecting) keepRef.current();
			const mark = document.getSelection()?.anchorNode?.parentElement;
			if (!was && selecting && mark && el.contains(mark)) take(el, mark);
		};
		const passive = { passive: true };
		el.addEventListener("touchstart", onTouchStart, passive);
		el.addEventListener("touchmove", onTouchMove, passive);
		el.addEventListener("touchend", onTouchEnd, passive);
		el.addEventListener("touchcancel", onTouchEnd, passive);
		el.addEventListener("wheel", onInput, passive);
		el.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("pointermove", onPointer);
		window.addEventListener("pointerup", onPointer);
		window.addEventListener("keydown", onKey, true);
		document.addEventListener("selectionchange", onSelection);
		return () => {
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchmove", onTouchMove);
			el.removeEventListener("touchend", onTouchEnd);
			el.removeEventListener("touchcancel", onTouchEnd);
			el.removeEventListener("wheel", onInput);
			el.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("pointermove", onPointer);
			window.removeEventListener("pointerup", onPointer);
			window.removeEventListener("keydown", onKey, true);
			document.removeEventListener("selectionchange", onSelection);
		};
	}, [listRef, bottomSpace, cardOpened, take]);

	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		const onScroll = () => {
			if (el.clientHeight === 0) return;
			const now = geometry(el);
			const cause = {
				written: written.current !== null && Math.abs(now.scrollTop - written.current) <= 1.5,
				byHand: byHand(),
			};
			written.current = null;
			if (!cause.written) lastScroll.current = performance.now();
			const byReader = movedByReader(seen.current, now, cause);
			following.current = followAfterScroll(following.current, seen.current, now, cause, bottomSpace);
			if (following.current && fromEnd(now) <= bottomSpace + 8) setUnseen(false);
			seen.current = now;
			if (following.current && fromEnd(now) > 1) keep();
			if (!keepPlace(byReader || cause.byHand) || !byReader || !staying(el)) return;
			const off = short.current;
			take(el);
			if (place.current) place.current.y -= off;
		};
		// Heard before the list library, which renders at once: by then a move by
		// the reader must be known for one, or it is put back.
		const first = { capture: true, passive: true };
		el.addEventListener("scroll", onScroll, first);
		return () => el.removeEventListener("scroll", onScroll, first);
	}, [listRef, bottomSpace, byHand, keep, keepPlace, staying, take]);

	useEffect(() => {
		const el = listRef.current;
		const column = el?.firstElementChild;
		if (!el || !column) return;
		// Opening a card grows the list under the reader without scrolling it. Its
		// row is measured, and the column resized, a frame or two after the tap.
		const onAct = (e: Event) => {
			const control = e.target instanceof Element && e.target.closest("button, summary, [role=button]");
			if (!control) return;
			const box = control.parentElement;
			card.current = { at: performance.now(), rowCount: rowCountRef.current, box, height: box?.offsetHeight ?? 0 };
			// What was tapped stays under the finger, whatever it opens.
			take(el, control);
		};
		const ro = new ResizeObserver((entries) => {
			if (el.clientHeight === 0) return;
			// The view itself: a keyboard beside it, a field growing, a turned
			// screen. At once, so that no frame shows the end under the keyboard.
			if (entries.some((entry) => entry.target === el)) {
				if (following.current && !busyIn(el)) toEnd();
				keepPlace();
			} else listResized();
			seen.current = geometry(el);
		});
		el.addEventListener("click", onAct, true);
		ro.observe(el);
		ro.observe(column);
		return () => {
			el.removeEventListener("click", onAct, true);
			ro.disconnect();
		};
	}, [listRef, keepPlace, listResized, take, toEnd]);

	// Only rows added at the end are new to the reader; rows read in above are not.
	const last = useRef<{ key: unknown; count: number }>({ key: undefined, count: 0 });
	useEffect(() => {
		const { key, count } = last.current;
		last.current = { key: lastKey, count: rowCount };
		const el = listRef.current;
		if (!startAtEnd || !el || rowCount <= count) return;
		const appended = count > 0 && lastKey !== key;
		if (appended && (!following.current || busyIn(el))) setUnseen(true);
		else keep();
	}, [listRef, rowCount, lastKey, startAtEnd, keep]);

	/** Follow from here on, wherever the reader is. */
	const follow = useCallback(() => {
		// Left selected, it would hold the list back from the next reply.
		const el = listRef.current;
		if (el && selectingIn(el)) document.getSelection()?.removeAllRanges();
		following.current = true;
		setUnseen(false);
		requestAnimationFrame(toEnd);
	}, [listRef, toEnd]);

	/**
	 * Carries out a position the list library writes, then puts right what it got
	 * wrong; at the end, goes to the end instead. The library works from the
	 * position it last heard of, which is behind while sizes are changing.
	 */
	const writeScroll = useCallback(
		(write: () => void) => {
			const el = listRef.current;
			if (el && following.current && !byHand() && !busyIn(el)) {
				toEnd();
				return;
			}
			keepPlace(byHand());
			write();
			if (el) {
				written.current = el.scrollTop;
				placedAt.current = el.scrollTop;
			}
			keepPlace();
		},
		[listRef, byHand, keepPlace, toEnd],
	);

	/**
	 * Before a row's new height is drawn: puts a reader away from the end right,
	 * and says whether the library is to take the list to its end instead. Not
	 * on iOS: there it saves up what it would write until the list has stopped,
	 * and writes it then, wherever the reader has gone since.
	 */
	const rowSized = useCallback((): boolean => {
		const el = listRef.current;
		// A card's own height is for `listResized` to judge.
		if (el && following.current && !byHand() && !busyIn(el)) return !WRITE_STOPS_FLING && !cardOpened();
		keepPlace();
		return false;
	}, [listRef, byHand, cardOpened, keepPlace]);

	/** Whether the list is kept at its end, for what is only done in front of the reader. */
	const isFollowing = useCallback(() => {
		const el = listRef.current;
		return following.current && el !== null && !busyIn(el);
	}, [listRef]);

	/** The row the reader's place is in, which must stay rendered to be held to. */
	const heldRow = useCallback((): number[] => {
		const index = place.current?.mark.closest("[data-index]")?.getAttribute("data-index");
		return index ? [Number(index)] : [];
	}, []);

	return { unseen, follow, isFollowing, writeScroll, heldRow, rowSized, mustRest };
}
