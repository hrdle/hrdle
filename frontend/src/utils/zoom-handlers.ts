import type React from "react";

/** Ask the conversation on screen to show an image full size. */
export function openLightbox(src: string) {
	window.dispatchEvent(
		new CustomEvent("hrdle-image-zoom", { detail: { src } }),
	);
}

// Module-level rather than per image: the chat re-renders on every push, and a
// handler closure made before the finger landed would not see where it landed.
let zoomTouchStart: { x: number; y: number } | null = null;

/**
 * Tap to zoom. A touch that moved is a scroll that began on the image, and
 * opening the lightbox for it took over the screen mid-swipe.
 */
export function zoomHandlers(src: string | undefined) {
	return {
		onClick: (e: React.MouseEvent) => {
			if (!src) return;
			e.preventDefault();
			e.stopPropagation();
			openLightbox(src);
		},
		onTouchStart: (e: React.TouchEvent) => {
			const touch = e.touches[0];
			zoomTouchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
		},
		onTouchEnd: (e: React.TouchEvent) => {
			if (!src) return;
			const touch = e.changedTouches[0];
			const start = zoomTouchStart;
			zoomTouchStart = null;
			if (start && touch && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) return;
			e.preventDefault();
			e.stopPropagation();
			openLightbox(src);
		},
	};
}
