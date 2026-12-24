import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";
import { type KeyboardSpot, parseSpot, spotName } from "../utils/keyboard-cover";

/**
 * Where the tablet's keyboard sits and how large it is drawn, remembered per
 * device. The keyboard inside is laid out at `KEYBOARD_BASE_WIDTH` and scaled
 * as a whole, so a size is one number here whichever keyboard is in the slot.
 */

/** The flick keyboard at its widest (`max-w-[480px]` in SoftKeyboard) and the slot's padding and border around it. */
export const KEYBOARD_BASE_WIDTH = 502;
const LETTER_ROWS = 4;
const PHONE_LETTER_ROW = 52;
/** Taller on a tablet, where a key as wide as this one read as a flat strip. */
const TABLET_LETTER_ROW = 65;

/** How tall a row of letters is, before the slot scales it. */
export function letterRowHeight(phone: boolean): number {
	return phone ? PHONE_LETTER_ROW : TABLET_LETTER_ROW;
}

/** How tall a phone's comes out with the band of candidates and the row of keys, and the handle above. */
export const PHONE_KEYBOARD_HEIGHT = 352;

export function keyboardBaseHeight(phone: boolean): number {
	return PHONE_KEYBOARD_HEIGHT + LETTER_ROWS * (letterRowHeight(phone) - PHONE_LETTER_ROW);
}

export type KeyboardSize = "small" | "medium" | "large";

export const KEYBOARD_SIZES: Record<KeyboardSize, number> = {
	small: 0.65,
	medium: 0.8,
	large: 1,
};

const DEFAULT_SIZE: KeyboardSize = "medium";
const DEFAULT_SPOT: KeyboardSpot = { edge: "bottom", align: "right" };

const SIZE_KEY = storageKey("tablet-keyboard-size");
const SPOT_KEY = storageKey("tablet-keyboard-spot");

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Kept for this page at least.
	}
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};
const notify = () => {
	for (const l of listeners) l();
};

let size: KeyboardSize | null = null;
let spot: KeyboardSpot | null = null;

function currentSize(): KeyboardSize {
	if (size) return size;
	const saved = read(SIZE_KEY);
	size = saved && saved in KEYBOARD_SIZES ? (saved as KeyboardSize) : DEFAULT_SIZE;
	return size;
}

function currentSpot(): KeyboardSpot {
	spot ??= parseSpot(read(SPOT_KEY)) ?? DEFAULT_SPOT;
	return spot;
}

export function setKeyboardSize(next: KeyboardSize) {
	size = next;
	write(SIZE_KEY, next);
	notify();
}

export function setKeyboardSpot(next: KeyboardSpot) {
	spot = next;
	write(SPOT_KEY, spotName(next));
	notify();
}

export function useKeyboardSize(): KeyboardSize {
	return useSyncExternalStore(subscribe, currentSize, () => DEFAULT_SIZE);
}

export function useKeyboardSpot(): KeyboardSpot {
	return useSyncExternalStore(subscribe, currentSpot, () => DEFAULT_SPOT);
}
