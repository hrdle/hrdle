import {
	useCallback,
	useEffect,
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

/**
 * A key pressed on a hardware keyboard. No browser says whether one is
 * attached until it is used; once it has been, a flick pad taking a third of
 * the screen is in the way, so Hrdle's keyboard stays down for the rest of the
 * visit unless asked back.
 */
let hardware = false;

function setHardware(next: boolean) {
	if (hardware === next) return;
	hardware = next;
	for (const l of listeners) l();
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
	const hardwareUsed = useSyncExternalStore(subscribe, () => hardware, () => false);
	const active = available && !system && !hardwareUsed;

	useEffect(() => {
		const el = target.current;
		if (!el || !active) return;
		// With `inputmode="none"` no on-screen keyboard is up, so a key event is a physical key.
		const onKey = (e: Event) => {
			if (e.isTrusted && (e as KeyboardEvent).key !== "Unidentified") setHardware(true);
		};
		el.addEventListener("keydown", onKey);
		return () => el.removeEventListener("keydown", onKey);
	}, [target, active]);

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
		setHardware(false);
		refocus();
	}, [refocus]);

	return {
		/** Hrdle's keyboard is on screen: the field must not raise the system's. */
		active,
		/** The system keyboard is standing in for Hrdle's, which can come back. */
		standingIn: available && (system || hardwareUsed),
		toSystem,
		toOwn,
	};
}

/**
 * Whether the field has focus, for a host that shows Hrdle's keyboard only
 * while it does. A tap elsewhere takes focus just before its click (on touch,
 * after the finger lifts); closing the keyboard then would move what was
 * tapped out from under the finger, and the click would land on whatever took
 * its place. So a blur is settled after the click that caused it, or shortly
 * after when nothing was clicked.
 */
export function useFieldFocus(target: RefObject<Field | null>) {
	const [focused, setFocused] = useState(false);

	const onFocus = useCallback(() => setFocused(true), []);

	const onBlur = useCallback(() => {
		let timer = 0;
		const done = () => {
			document.removeEventListener("click", done, true);
			window.clearTimeout(timer);
			window.setTimeout(() => setFocused(document.activeElement === target.current), 0);
		};
		document.addEventListener("click", done, true);
		timer = window.setTimeout(done, 400);
	}, [target]);

	return { focused, onFocus, onBlur };
}
