import { useEffect, useRef } from "react";
import { createLayerHistory } from "../utils/layer-history";

const layers = createLayerHistory(() => window.history.pushState({ layer: true }, "", window.location.href));
let closeTop: (() => void) | null = null;

// Registered as the module loads, in the capture phase, so that it runs before
// the layout's handler and a file viewer's, which would act on the screen
// under the layer.
window.addEventListener(
	"popstate",
	(e) => {
		if (!closeTop || !layers.pop()) return;
		e.stopImmediatePropagation();
		closeTop();
	},
	true,
);

/** Back closes the page that uses this, which covers the screen, and nothing under it. One at a time. */
export function useBackCloses(onClose: () => void) {
	const latest = useRef(onClose);
	latest.current = onClose;
	useEffect(() => {
		closeTop = () => latest.current();
		layers.sync(1);
		return () => {
			closeTop = null;
			layers.sync(0);
		};
	}, []);
}
