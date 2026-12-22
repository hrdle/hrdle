import { type ReactNode, useLayoutEffect, useRef } from "react";
import { type Band, bandsOf, flowDuration, frontAt, partAfter } from "../../utils/reply-flow";

/** Leave for one reply to be let out line by line rather than shown at once. */
export interface FlowLeave {
	/** Closed a frame after it is given: a row drawn again later has been read. */
	open: boolean;
	/** The scrolling list. A press anywhere on it shows the rest. */
	list: () => HTMLElement | null;
	/** The row changed height. Told at once: heard from an observer, the end is a frame or two behind and shakes. */
	resized: (row: HTMLElement) => void;
}

/** Drawn past the text's own box: an underline, a focus ring, a letter's overhang. */
const MARGIN = 40;

/** The Markdown's paragraphs, lists, tables and so on: `Markdown` draws them in one box. */
const blocksOf = (root: HTMLElement): Element[] => [...(root.firstElementChild?.children ?? [])];

/** The list is drawn again each time a row grows, which a slow phone cannot do every frame. */
const GROW_EVERY_MS = 30;

/** Everything shows this long after the start whatever happens: a release never heard of, no frames drawn. */
const SURELY_MS = 3000;

/** Where the text and pictures of `blocks` are, relative to `root`. */
function boxesOf(root: HTMLElement, blocks: Element[]): Band[] {
	const origin = root.getBoundingClientRect();
	const boxes: Band[] = [];
	const add = (r: DOMRect) => {
		if (r.width <= 1 || r.height <= 1) return;
		const right = Math.min(r.right, origin.right) - origin.left;
		boxes.push({ top: r.top - origin.top, bottom: r.bottom - origin.top, left: Math.min(r.left - origin.left, right), right });
	};
	const range = document.createRange();
	for (const block of blocks) {
		for (const picture of block.querySelectorAll("img, video, iframe")) add(picture.getBoundingClientRect());
		const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
		while (texts.nextNode()) {
			range.selectNodeContents(texts.currentNode);
			for (const rect of range.getClientRects()) add(rect);
		}
	}
	return boxes;
}

/**
 * Lets out everything in `root` from its block number `from` on, and returns
 * what shows the rest at once. Written straight to the page: only the list's
 * height is React's business while it runs.
 */
function letOut(root: HTMLElement, from: number, list: HTMLElement, resized: FlowLeave["resized"]): () => void {
	const row = root.closest<HTMLElement>("[data-index]") ?? root;
	const measure = () => bandsOf(boxesOf(root, blocksOf(root).slice(from)));
	let bands = measure();
	const { width, height: before } = root.getBoundingClientRect();
	let height = before;
	if (bands.length === 0) return () => {};

	const duration = flowDuration(bands.length);
	let part = 0;
	let last = performance.now();
	let grownTo = 0;
	let grownAt = Number.NEGATIVE_INFINITY;
	let pressed = false;
	let frame = 0;
	let ending: ReturnType<typeof setTimeout> | undefined;

	const draw = (measured = false) => {
		const { top, bottom, right } = frontAt(bands, part);
		const grew = bottom !== grownTo;
		if (grew) {
			if (!measured && last - grownAt < GROW_EVERY_MS) return false;
			grownTo = bottom;
			grownAt = last;
		}
		root.style.clipPath = `polygon(${-MARGIN}px ${-MARGIN}px, ${width + MARGIN}px ${-MARGIN}px, ${width + MARGIN}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${-MARGIN}px ${bottom}px)`;
		// A margin rather than a height, so that nothing inside is laid out again.
		root.style.marginBottom = `${Math.min(0, bottom - height)}px`;
		return grew;
	};
	const stop = () => {
		cancelAnimationFrame(frame);
		clearTimeout(ending);
		clearTimeout(surely);
		root.style.clipPath = "";
		root.style.marginBottom = "";
		row.style.overflowY = "";
		list.removeEventListener("pointerdown", onPress);
		list.removeEventListener("click", finish);
		root.removeEventListener("focusin", finish);
		window.removeEventListener("pointerup", onRelease);
		window.removeEventListener("pointercancel", onRelease);
		window.removeEventListener("pointermove", onMove);
		document.removeEventListener("visibilitychange", finish);
	};
	const finish = () => {
		stop();
		if (row.isConnected) resized(row);
	};
	// Still while pressed, or a link would run from under the finger; the rest
	// comes after the click that the release may still become.
	const onPress = () => {
		pressed = true;
	};
	const onRelease = () => {
		if (!pressed) return;
		clearTimeout(ending);
		ending = setTimeout(finish, 0);
	};
	const onMove = (e: PointerEvent) => {
		if (e.buttons === 0) onRelease();
	};
	const step = () => {
		const now = performance.now();
		if (!pressed) part += (now - last) / duration;
		last = now;
		// Turned, or its text resized: the lines are elsewhere now.
		const box = root.getBoundingClientRect();
		if (part >= 1 || !root.isConnected || Math.abs(box.width - width) > 1) {
			finish();
			return;
		}
		// A picture or a card that takes its height only now moves the lines below it.
		const measured = Math.abs(box.height - height) > 1;
		if (measured) {
			const now = measure();
			if (now.length === 0) {
				finish();
				return;
			}
			part = partAfter(part, bands, now);
			bands = now;
			height = box.height;
		}
		if ((!pressed || measured) && draw(measured)) resized(row);
		frame = requestAnimationFrame(step);
	};

	const surely = setTimeout(finish, SURELY_MS);
	// What is not out yet still counts as something to scroll to unless cut off here.
	row.style.overflowY = "clip";
	draw();
	list.addEventListener("pointerdown", onPress);
	list.addEventListener("click", finish);
	root.addEventListener("focusin", finish);
	window.addEventListener("pointerup", onRelease);
	window.addEventListener("pointercancel", onRelease);
	window.addEventListener("pointermove", onMove);
	document.addEventListener("visibilitychange", finish);
	frame = requestAnimationFrame(step);
	return stop;
}

/**
 * The words of a reply. With leave to, they flow in; when they go on from what
 * was already shown, only what was added does.
 */
export function ReplyWords({ words, flow, className, children }: { words: string; flow?: FlowLeave; className?: string; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const shown = useRef({ words: "", blocks: 0 });

	// A layout effect of the row's child runs before the list measures the row,
	// so the reply's full height is never seen.
	useLayoutEffect(() => {
		const root = ref.current;
		if (!root) return;
		const before = shown.current;
		shown.current = { words, blocks: blocksOf(root).length };
		const list = flow?.list();
		if (!flow?.open || !list || list.clientHeight === 0) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		return letOut(root, before.words && words.startsWith(before.words) ? before.blocks : 0, list, flow.resized);
	}, [words, flow]);

	return (
		<div ref={ref} className={className} data-testid="chat-reply">
			{children}
		</div>
	);
}
