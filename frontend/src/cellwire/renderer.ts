import i18n from "i18next";
import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";
import { showToast } from "../utils/toast";
import { keepsFailing, withFailure } from "./failures";
import { glAvailable, setGlFailed } from "./gl";

/**
 * What draws the terminals: the page's own cells, or xterm.js where cells
 * cannot be. Nobody chooses it, so the console says which it is and why.
 */

const FAILURES = storageKey("cell-renderer-failures");
/** Drawing this long without failing, a load is one that worked. */
const WORKED_MS = 60_000;

type Forced = "cells" | "xterm" | null;

/** `?renderer=` holds one page to a renderer, to look into a difference between them. */
function readForced(): Forced {
	try {
		const v = new URLSearchParams(window.location.search).get("renderer");
		return v === "cells" || v === "xterm" ? v : null;
	} catch {
		return null;
	}
}

function readKeepsFailing(): boolean {
	try {
		return keepsFailing(localStorage.getItem(FAILURES), __APP_VERSION__, Date.now());
	} catch {
		return false;
	}
}

// Read as the page loads: the app rewrites its address as it moves about.
const forced = readForced();
let failed = false;
let heldBack: boolean | undefined;
/** Null until the server answers a subscribe; false for one that sends no cells. */
let serverCells: boolean | null = null;
let said: string | null = null;
let worked: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
let onFailed: () => void = () => {};

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function notify() {
	for (const l of listeners) l();
}

/** Why this page cannot draw cells, whatever the server sends. */
function pageReason(): string | null {
	if (forced === "xterm") return "asked for";
	if (failed) return "drawing failed";
	heldBack ??= forced !== "cells" && readKeepsFailing();
	if (heldBack) return "failed on the last loads";
	return glAvailable() ? null : "no WebGL2 in hardware";
}

/** Whether a subscribe should ask for cells. */
export function wantsCells(): boolean {
	return pageReason() === null;
}

/** Whether terminals draw from cells. A server that answered without them (an older peer) gets xterm.js. */
export function usingCells(): boolean {
	const reason = pageReason() ?? (serverCells === false ? "the server sends no cells" : null);
	if (reason !== said) {
		if (reason) console.log(`[cellwire] drawing with xterm.js: ${reason}`);
		else if (said) console.log("[cellwire] drawing cells again");
		said = reason;
	}
	return reason === null;
}

export function setServerCells(v: boolean | null): void {
	if (v && !worked && forced === null) {
		worked = setTimeout(() => {
			if (failed) return;
			try {
				localStorage.removeItem(FAILURES);
			} catch {
				// Nothing was kept either.
			}
		}, WORKED_MS);
	}
	if (serverCells === v) return;
	serverCells = v;
	notify();
}

/** Called once the page has given up on cells, to ask the server for text instead. */
export function setOnCellsFailed(fn: () => void): void {
	onFailed = fn;
}

/**
 * Drawing cells failed: every terminal goes to xterm.js until the page is
 * loaded again. Every pane may fail at once, and the first to say so has
 * switched them all.
 */
export function failCells(what: string, error?: unknown): void {
	if (failed || pageReason() !== null) return;
	failed = true;
	console.error(`[cellwire] ${what}:`, error);
	try {
		localStorage.setItem(FAILURES, withFailure(localStorage.getItem(FAILURES), __APP_VERSION__, Date.now()));
	} catch {
		// The next load tries again.
	}
	onFailed();
	notify();
	showToast({ text: i18n.t("terminal.fastFailed"), error: true });
}

setGlFailed(failCells);

export function useCellRenderer(): boolean {
	return useSyncExternalStore(subscribe, usingCells);
}
