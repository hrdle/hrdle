import {
	useCallback,
	useEffect,
	useState,
	useSyncExternalStore,
	type RefObject,
} from "react";
import { isTouchDevice } from "../utils/touch-device";
import type { Field } from "./field";
import { isKeyboardHandle } from "./on-screen";
import { systemKeyboardUp } from "./system-keyboard";

const listeners = new Set<() => void>();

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

/**
 * Whether a field shows Hrdle's keyboard or the system's. A touch screen
 * always starts with Hrdle's; the system key switches one field for this
 * visit, because password managers, screen readers and other languages need
 * the system keyboard now and then.
 */
export function useSoftKeyboard(target: RefObject<Field | null>, startOnSystem = false) {
	const [system, setSystem] = useState(startOnSystem);
	const available = isTouchDevice();
	const hardwareUsed = useSyncExternalStore(subscribe, () => hardware, () => false);
	const active = available && !system && !hardwareUsed;

	useEffect(() => {
		const el = target.current;
		if (!el || !active) return;
		// With `inputmode="none"` no on-screen keyboard should be up, so a key event
		// is a physical key, unless the system's came up all the same.
		const onKey = (e: Event) => {
			if (!systemKeyboardUp() && e.isTrusted && (e as KeyboardEvent).key !== "Unidentified") setHardware(true);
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
		/** It was asked for by the system key, not taken by a hardware key. */
		chosen: available && system,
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
			window.setTimeout(() => {
				const now = document.activeElement;
				if (isKeyboardHandle(now)) now.addEventListener("blur", onBlur, { once: true });
				else setFocused(now === target.current);
			}, 0);
		};
		document.addEventListener("click", done, true);
		timer = window.setTimeout(done, 400);
	}, [target]);

	/** Takes the focus away now: nothing was tapped, so there is no click to wait for. */
	const leave = useCallback(() => {
		target.current?.blur();
		setFocused(false);
	}, [target]);

	return { focused, onFocus, onBlur, leave };
}
