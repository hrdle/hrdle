/**
 * The cols and rows that fit in a terminal's parent element.
 *
 * FitAddon reads the parent's computed width, which under `box-sizing:
 * border-box` includes the parent's own padding, and subtracts only the
 * terminal element's padding. With the pane's padding on the parent, that
 * proposed a column (and sometimes a row) more than fits, and the last one
 * was drawn under the pane's clipped edge.
 */
export interface FitTarget {
	element?: HTMLElement;
	_core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } };
}

export function fitInParent(term: unknown): { cols: number; rows: number } | undefined {
	const t = term as FitTarget;
	const parent = t.element?.parentElement;
	const cell = t._core?._renderService?.dimensions?.css?.cell;
	if (!parent || !cell || cell.width === 0 || cell.height === 0) return undefined;
	return fitCells(window.getComputedStyle(parent), cell);
}

/**
 * Pure part of `fitInParent`: the content box of a computed style, in cells.
 * Undefined for a parent that is not laid out (a pane showing the chat hides
 * its terminal), as FitAddon's NaN was: the window's size is summed from every
 * pane, and a hidden one counted as two columns shrank the window to the
 * visible panes alone, which the server then divided again.
 */
export function fitCells(
	style: Pick<CSSStyleDeclaration, "getPropertyValue">,
	cell: { width: number; height: number },
): { cols: number; rows: number } | undefined {
	const px = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
	const borderBox = style.getPropertyValue("box-sizing") === "border-box";
	const insetX = borderBox ? px("padding-left") + px("padding-right") + px("border-left-width") + px("border-right-width") : 0;
	const insetY = borderBox ? px("padding-top") + px("padding-bottom") + px("border-top-width") + px("border-bottom-width") : 0;
	const width = Math.max(0, px("width") - insetX);
	const height = Math.max(0, px("height") - insetY);
	if (width === 0 || height === 0) return undefined;
	// A hair under a whole cell is a whole cell: the computed width carries
	// rounding from the layout's fractions.
	const eps = 0.01;
	return {
		cols: Math.max(2, Math.floor(width / cell.width + eps)),
		rows: Math.max(1, Math.floor(height / cell.height + eps)),
	};
}
