import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";

const KEY = storageKey("voice-auto-send");

/** How long a silence ends a recording. */
export const VOICE_SILENCE_OPTIONS = [1500, 2000, 3000, 5000] as const;

export interface VoiceAutoSend {
	enabled: boolean;
	silenceMs: number;
	/** Listen for the next words as soon as the last have gone, until stopped. */
	continuous: boolean;
}

const DEFAULT: VoiceAutoSend = { enabled: false, silenceMs: 2000, continuous: false };

/** Off for anything this does not recognize: what it turns on is sending without a tap. */
export function parseVoiceAutoSend(saved: string | null): VoiceAutoSend {
	try {
		const value = JSON.parse(saved ?? "null");
		return {
			enabled: value?.enabled === true,
			silenceMs: VOICE_SILENCE_OPTIONS.find((ms) => ms === value?.silenceMs) ?? DEFAULT.silenceMs,
			continuous: value?.continuous === true,
		};
	} catch {
		return DEFAULT;
	}
}

function load(): VoiceAutoSend {
	try {
		return parseVoiceAutoSend(localStorage.getItem(KEY));
	} catch {
		return DEFAULT;
	}
}

// One store for the page: the settings can be open beside the chat.
let current: VoiceAutoSend | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function get(): VoiceAutoSend {
	current ??= load();
	return current;
}

export function setVoiceAutoSend(next: VoiceAutoSend): void {
	current = next;
	try {
		localStorage.setItem(KEY, JSON.stringify(next));
	} catch {
		// Kept for this page at least.
	}
	for (const listener of listeners) listener();
}

/** Whether a dictation ends and sends itself, on this device. */
export function useVoiceAutoSend(): VoiceAutoSend {
	return useSyncExternalStore(subscribe, get);
}
