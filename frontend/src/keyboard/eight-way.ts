import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";

/** A switch of the keyboard's, kept on this device and off until turned on, unless `initial` says otherwise. */
function deviceSwitch(key: string, initial = false) {
	// One store for the page: the settings can be open over a keyboard.
	let current: boolean | null = null;
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	};
	const load = () => {
		try {
			return (localStorage.getItem(key) ?? String(initial)) === "true";
		} catch {
			return initial;
		}
	};
	const get = () => {
		current ??= load();
		return current;
	};
	return {
		set(next: boolean): void {
			current = next;
			try {
				localStorage.setItem(key, String(next));
			} catch {
				// Kept for this page at least.
			}
			for (const listener of listeners) listener();
		},
		get,
		use: () => useSyncExternalStore(subscribe, get),
	};
}

/** Whether the kana keys take diagonal flicks too. */
export const { set: setEightWay, use: useEightWay } = deviceSwitch(storageKey("keyboard-eight-way"));

/** Whether Mozc converts, in the page. */
export const { set: setMozc, use: useMozc } = deviceSwitch(storageKey("keyboard-mozc-on"));

/** Whether the keyboard is laid out as a PC's rather than for flicks. */
export const { set: setPcLayout, use: usePcLayout } = deviceSwitch(storageKey("keyboard-pc-layout"));

/** Whether the mode key opens the other layers by flick. */
export const { set: setLayerFlick, get: layerFlickOn, use: useLayerFlick } = deviceSwitch(storageKey("keyboard-layer-flick"));

/** Whether the edges between the keys move towards the likelier next one. */
export const { set: setPredictKeys, use: usePredictKeys } = deviceSwitch(storageKey("keyboard-predict-keys"));

/** Whether they move further than usual, while they do. */
export const { set: setPredictStrongly, use: usePredictStrongly } = deviceSwitch(storageKey("keyboard-predict-strongly"));

/** Whether where presses land and which are put right is measured, on this device alone. */
export const { set: setMeasureTaps, use: useMeasureTaps } = deviceSwitch(storageKey("keyboard-measure-taps"));

/** Whether a key shakes the device as it is pressed. */
export const { set: setVibration, get: vibrationOn, use: useVibration } = deviceSwitch(storageKey("keyboard-vibration"), true);
