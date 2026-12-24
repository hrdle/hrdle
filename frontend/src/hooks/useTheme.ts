import { useSyncExternalStore } from "react";
import {
	applyTheme,
	effectiveNoise,
	NOISE_STORAGE_KEY,
	type Noise,
	parseNoise,
	parseTheme,
	THEME_INFO,
	THEME_STORAGE_KEY,
	type Theme,
} from "../utils/theme";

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
	} catch {}
}

interface ThemeState {
	theme: Theme;
	/** What was chosen, which may be null; `noise` from the hook is what is drawn. */
	chosenNoise: Noise | null;
}

/** One store for the page: the settings screen and the effect layer read the same values. */
let state: ThemeState = {
	theme: parseTheme(read(THEME_STORAGE_KEY)),
	chosenNoise: parseNoise(read(NOISE_STORAGE_KEY)),
};
const listeners = new Set<() => void>();

function update(next: ThemeState) {
	state = next;
	applyTheme(document.documentElement, state.theme, state.chosenNoise);
	for (const listener of listeners) listener();
}

export function setTheme(theme: Theme) {
	write(THEME_STORAGE_KEY, theme);
	update({ ...state, theme });
}

export function setNoise(noise: Noise) {
	write(NOISE_STORAGE_KEY, noise);
	update({ ...state, chosenNoise: noise });
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useTheme() {
	const current = useSyncExternalStore(subscribe, () => state);
	return {
		theme: current.theme,
		/** The noise drawn now: null for Night and Day. */
		noise: effectiveNoise(current.theme, current.chosenNoise),
		scheme: THEME_INFO[current.theme].scheme,
		setTheme,
		setNoise,
	} as const;
}
