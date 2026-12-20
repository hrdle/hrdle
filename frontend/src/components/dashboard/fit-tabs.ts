/**
 * Which tabs fit a row, the rest folding into one "+N" tab at the end. The
 * selected tab always stays in view: when it would fold, it takes the last
 * visible place instead. Widths are in px, `more` is the fold tab's own width
 * and `chrome` what the row spends around its tabs.
 */
export function fitTabs(
	widths: readonly number[],
	selected: number,
	available: number,
	more: number,
	chrome: number,
): { shown: number[]; folded: number } {
	const all = widths.map((_, i) => i);
	const total = widths.reduce((sum, w) => sum + w, chrome);
	if (total <= available) return { shown: all, folded: 0 };

	let best: number[] = [];
	for (let k = widths.length - 1; k >= 1; k--) {
		let shown = all.slice(0, k);
		if (selected >= 0 && !shown.includes(selected)) {
			shown = [...shown.slice(0, k - 1), selected];
		}
		const width = shown.reduce((sum, i) => sum + widths[i], chrome + more);
		if (width <= available) {
			best = shown;
			break;
		}
	}
	// Even one tab and the fold overflow: show the selected one alone.
	if (best.length === 0) best = [selected >= 0 ? selected : 0];
	return { shown: best, folded: widths.length - best.length };
}
