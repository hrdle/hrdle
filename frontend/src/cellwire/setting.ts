import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";
import { sharedGl } from "./gl";

export type TerminalRenderer = "xterm" | "cells";

const KEY = storageKey("terminal-renderer");

function load(): TerminalRenderer {
	try {
		const forced = new URLSearchParams(window.location.search).get("renderer");
		if (forced === "cells" || forced === "xterm") return forced;
		return localStorage.getItem(KEY) === "cells" ? "cells" : "xterm";
	} catch {
		return "xterm";
	}
}

let current: TerminalRenderer | null = null;
/** Null until the server answers a subscribe; false for a server that sends no cells. */
let serverCells: boolean | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function notify() {
	for (const l of listeners) l();
}

export function terminalRenderer(): TerminalRenderer {
	current ??= load();
	return current;
}

export function setTerminalRenderer(next: TerminalRenderer): void {
	current = next;
	try {
		localStorage.setItem(KEY, next);
	} catch {
		// Kept for this page at least.
	}
	notify();
}

/** Whether a subscribe should ask for cells: chosen, and a page that can draw them. */
export function wantsCells(): boolean {
	return terminalRenderer() === "cells" && sharedGl() !== null;
}

export function setServerCells(v: boolean | null): void {
	if (serverCells === v) return;
	serverCells = v;
	notify();
}

/**
 * Whether terminals draw from cells. A server that answered without them (an
 * older peer) gets xterm.js, whatever the setting says.
 */
export function usingCells(): boolean {
	return wantsCells() && serverCells !== false;
}

export function useCellRenderer(): boolean {
	return useSyncExternalStore(subscribe, usingCells);
}

export function useTerminalRendererSetting(): TerminalRenderer {
	return useSyncExternalStore(subscribe, terminalRenderer);
}
