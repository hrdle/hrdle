/**
 * The back gesture for layers drawn over the app (a drawer, a page over it).
 * Each layer opened puts one entry on the browser's history, so back closes
 * the top layer instead of reaching whatever is underneath - on a phone that
 * is the layout's own handler, which would switch the chat behind the layer
 * to the terminal and leave the layer open.
 *
 * A layer closed from its own button leaves its entry behind rather than
 * calling `history.back()`: a traversal is asynchronous, and the layout pushes
 * entries of its own as the screen under the layer changes, so a back issued
 * here could land after one of those and undo the wrong thing. The entry left
 * behind is then the layout's, and back does what it does without a layer.
 */
export interface LayerHistory {
	/** The number of layers now open. */
	sync(open: number): void;
	/** A back press. True when it closes one of these layers. */
	pop(): boolean;
}

export function createLayerHistory(push: () => void): LayerHistory {
	let owned = 0;
	return {
		sync(open) {
			for (; owned < open; owned++) push();
			owned = open;
		},
		pop() {
			if (owned === 0) return false;
			owned--;
			return true;
		},
	};
}
