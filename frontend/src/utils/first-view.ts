import { useSyncExternalStore } from "react";
import { storageKey } from "./app-storage";

/** What a pane with an agent shows on this device until someone switches it there. */
export type FirstView = "terminal" | "chat";

const KEY = storageKey("first-view");

let view: FirstView | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

export function readFirstView(read: () => string | null): FirstView {
	try {
		return read() === "chat" ? "chat" : "terminal";
	} catch {
		return "terminal";
	}
}

function current(): FirstView {
	view ??= readFirstView(() => localStorage.getItem(KEY));
	return view;
}

export function setFirstView(next: FirstView) {
	view = next;
	try {
		localStorage.setItem(KEY, next);
	} catch {
		// Kept for this page at least.
	}
	for (const l of listeners) l();
}

export function useFirstView(): FirstView {
	return useSyncExternalStore(subscribe, current, () => "terminal");
}
