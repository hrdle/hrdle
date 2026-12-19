// A PC gets the tablet layout: there is no desktop one.
// - tablet: a touch device with a screen of at least 640x500, or a non-touch
//   window at least 640px wide
// - mobile: anything smaller
export type DeviceType = "mobile" | "tablet";

function isTouchDevice(): boolean {
	const hasTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
	const hasCoarsePointer = window.matchMedia("(pointer: coarse)").matches;
	return hasTouch && hasCoarsePointer;
}

export function checkDeviceType(): DeviceType {
	// A touch device is decided by its physical screen, so turning it does not
	// switch layouts.
	if (isTouchDevice()) {
		const shortSide = Math.min(screen.width, screen.height);
		const longSide = Math.max(screen.width, screen.height);
		if (shortSide >= 500 && longSide >= 640) return "tablet";
		return "mobile";
	}
	// Includes DevTools' device emulation, which reports a fine pointer.
	return window.innerWidth < 640 ? "mobile" : "tablet";
}

export function isPhone(): boolean {
	return checkDeviceType() === "mobile";
}
