import {
	useCallback,
	useState,
	useSyncExternalStore,
	type RefObject,
} from "react";
import { storageKey } from "../utils/app-storage";
import { isTouchDevice } from "../utils/touch-device";
import type { Field } from "./field";

export type KeyboardChoice = "own" | "system";

const KEY = storageKey("soft-keyboard");
const listeners = new Set<() => void>();
let current: KeyboardChoice | null = null;

function load(): KeyboardChoice {
	try {
		const forced = new URLSearchParams(window.location.search).get("keyboard");
		if (forced === "own" || forced === "system") return forced;
		return localStorage.getItem(KEY) === "own" ? "own" : "system";
	} catch {
		return "system";
	}
}

export function keyboardChoice(): KeyboardChoice {
	current ??= load();
	return current;
}

export function setKeyboardChoice(next: KeyboardChoice): void {
	current = next;
	try {
		localStorage.setItem(KEY, next);
	} catch {
		// Kept for this page at least.
	}
	for (const l of listeners) l();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useKeyboardChoice(): KeyboardChoice {
	return useSyncExternalStore(
		subscribe,
		keyboardChoice,
		() => "system" as const,
	);
}

/**
 * Whether a field shows Hrdle's keyboard or the system's, with the switch the
 * system key makes. The switch is per field and per visit: password managers
 * and screen readers need the system keyboard now and then, which is not a
 * reason to give up the other for good.
 */
export function useSoftKeyboard(target: RefObject<Field | null>) {
	const choice = useKeyboardChoice();
	const [system, setSystem] = useState(false);
	const available = choice === "own" && isTouchDevice();

	const refocus = useCallback(() => {
		const el = target.current;
		if (!el) return;
		el.blur();
		window.setTimeout(() => el.focus(), 50);
	}, [target]);

	const toSystem = useCallback(() => {
		setSystem(true);
		refocus();
	}, [refocus]);

	const toOwn = useCallback(() => {
		setSystem(false);
		refocus();
	}, [refocus]);

	return {
		/** Hrdle's keyboard is on screen: the field must not raise the system's. */
		active: available && !system,
		/** The system keyboard is standing in for Hrdle's, which can come back. */
		standingIn: available && system,
		toSystem,
		toOwn,
	};
}
