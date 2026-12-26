/** A place in the page's text. */
export interface TextPoint {
	node: Text;
	offset: number;
}

/** The place in `list`'s text nearest a point on the screen, or null where there is none on that line. */
export function pointAt(list: Element, x: number, y: number): TextPoint | null {
	const at = document.caretPositionFromPoint(x, y);
	if (!at || !(at.offsetNode instanceof Text) || !list.contains(at.offsetNode)) return null;
	return { node: at.offsetNode, offset: at.offset };
}

/** The box of the character before or after a place. */
export function charBox({ node, offset }: TextPoint, side: "before" | "after"): DOMRect {
	const range = document.createRange();
	const from = Math.max(0, Math.min(side === "before" ? offset - 1 : offset, node.length - 1));
	range.setStart(node, from);
	range.setEnd(node, Math.min(from + 1, node.length));
	// A character a line breaks after can have a box on each line.
	const boxes = range.getClientRects();
	return boxes[side === "before" ? 0 : boxes.length - 1] ?? range.getBoundingClientRect();
}

/** Where the word around the character at `index` starts and ends. */
export function wordAround(text: string, index: number): [number, number] {
	// Japanese has no spaces to go by.
	for (const { segment, index: start } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
		if (index < start + segment.length) return [start, start + segment.length];
	}
	return [index, Math.min(index + 1, text.length)];
}

/** Whether `a` comes before `b` in the page. */
export function isBefore(a: TextPoint, b: TextPoint): boolean {
	if (a.node === b.node) return a.offset < b.offset;
	return !!(a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * A range's text with the line breaks it has on the screen. The selection's
 * own text is empty where the page has turned the system's selecting off, and
 * the range's has no line between two paragraphs.
 */
export function laidOutText(range: Range): string {
	const around = range.commonAncestorContainer;
	const inCode = (around instanceof Element ? around : around.parentElement)?.closest("pre");
	const page = document.createElement("div");
	page.style.cssText = `position:fixed;left:-9999px;top:0;width:600px;${inCode ? "white-space:pre" : ""}`;
	page.append(range.cloneContents());
	document.body.append(page);
	// biome-ignore lint/performance/useDomNodeTextContent: textContent has no line between two paragraphs
	const text = page.innerText;
	page.remove();
	return inCode ? text : text.trim();
}
