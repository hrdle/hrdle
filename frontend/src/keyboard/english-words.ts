import { useEffect, useSyncExternalStore } from "react";
import type { EnglishWords } from "../../../shared/english-words";
import { API_BASE, authFetch } from "../services/api";

/** How old the list may be when letters are next shown: what was just sent joins it soon, not at once. */
const STALE_MS = 5 * 60_000;

let words: readonly string[] = [];
let loadedAt = Number.NEGATIVE_INFINITY;
let loading = false;
const listeners = new Set<() => void>();

async function load(): Promise<void> {
	if (loading || performance.now() - loadedAt < STALE_MS) return;
	loading = true;
	try {
		const res = await authFetch(`${API_BASE}/api/keyboard/words`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const body = (await res.json()) as Partial<EnglishWords>;
		if (Array.isArray(body.words)) words = body.words.filter((w) => typeof w === "string");
		loadedAt = performance.now();
		for (const l of listeners) l();
	} catch (err) {
		console.warn("keyboard: the English words did not load", err);
	} finally {
		loading = false;
	}
}

const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

/**
 * The English words the person has sent, from this app's own server even when
 * the pane is a peer's: they are the person's, not the machine's. Loaded with
 * the keyboard, so the first letter has them, and again as `letters` show.
 */
export function useEnglishWords(letters: boolean): readonly string[] {
	// biome-ignore lint/correctness/useExhaustiveDependencies: the letters showing is the trigger
	useEffect(() => void load(), [letters]);
	return useSyncExternalStore(subscribe, () => words);
}
