/**
 * Whether the device is worked with a finger, so that focusing a text box
 * brings an on-screen keyboard up over what the person is reading.
 */
export function isTouchDevice(): boolean {
	const hasTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
	return hasTouch && window.matchMedia("(pointer: coarse)").matches;
}
