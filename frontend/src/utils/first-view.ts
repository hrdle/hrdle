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

function current(): FirstView {
	if (view === null) {
		try {
			view = localStorage.getItem(KEY) === "chat" ? "chat" : "terminal";
		} catch {
			view = "terminal";
		}
	}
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
