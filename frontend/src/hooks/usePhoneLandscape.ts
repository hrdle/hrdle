import { useSyncExternalStore } from "react";
import { isPhone } from "../utils/device-type";

function landscape(): boolean {
	const type = window.screen.orientation?.type;
	if (type) return type.startsWith("landscape");
	// Safari before 16.4 has no screen.orientation. The viewport is no answer on
	// its own: the system keyboard shortens it, and a portrait phone reads as wide.
	const angle = (window as { orientation?: number }).orientation;
	return typeof angle === "number" && Math.abs(angle) === 90;
}

function subscribe(onChange: () => void): () => void {
	const orientation = window.screen.orientation;
	orientation?.addEventListener?.("change", onChange);
	window.addEventListener("orientationchange", onChange);
	return () => {
		orientation?.removeEventListener?.("change", onChange);
		window.removeEventListener("orientationchange", onChange);
	};
}

/**
 * Whether this is a phone held sideways. Its screen is then too short for a
 * keyboard under the terminal, so the keyboard is placed as the tablet's is.
 */
export function usePhoneLandscape(): boolean {
	return useSyncExternalStore(subscribe, () => isPhone() && landscape(), () => false);
}
