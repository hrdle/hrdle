import { storageKey } from "../../utils/app-storage";
import { leavingUnasked } from "../../utils/leave-page";
import { isSensitivePath } from "../../utils/sensitive-files";

/**
 * Unsaved text kept in this browser: a phone ends a page in the background
 * without asking, and the edit held in memory goes with it.
 *
 * In localStorage because a write there is done when it returns, which one
 * made as the page is hidden has to be. It is plain text on the device, so a
 * file that may hold a secret is never kept, and the rest go after a week or
 * with a logout, which clears every key it does not list.
 */
export interface KeptDraft {
	content: string;
	/** The hash the edit began from. */
	baseHash: string | null;
	/** When it was last typed in. */
	at: number;
}

const PREFIX = storageKey("file-draft:");
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const WRITE_AFTER_MS = 500;
/**
 * Of the 5M characters or so a browser gives everything stored here. The
 * largest file that opens for editing fits, with every character escaped.
 */
const MAX_CHARS = 3_000_000;

const waiting = new Map<string, KeptDraft>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Where the draft of a file is kept, or null for one that is not to be. */
export function keptDraftKey(peerId: string | undefined, path: string): string | null {
	return isSensitivePath(path) ? null : `${PREFIX}${peerId ?? "local"}:${path}`;
}

function parse(raw: string | null): KeptDraft | null {
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as Partial<KeptDraft> | null;
		if (typeof value?.content !== "string" || typeof value.at !== "number") return null;
		return { content: value.content, baseHash: value.baseHash ?? null, at: value.at };
	} catch {
		return null;
	}
}

/** Drops what is too old, and the oldest of what is too much beside `coming`. */
function makeRoom(coming: string, chars: number): void {
	const others = Object.keys(localStorage)
		.filter((key) => key.startsWith(PREFIX) && key !== coming)
		.map((key) => {
			const raw = localStorage.getItem(key);
			return { key, chars: raw?.length ?? 0, at: parse(raw)?.at ?? 0 };
		})
		.sort((a, b) => b.at - a.at);
	let all = chars;
	for (const other of others) {
		all += other.chars;
		if (Date.now() - other.at > KEEP_MS || all > MAX_CHARS) localStorage.removeItem(other.key);
	}
}

/** Run as the page loads: nobody may edit a file again to have it done then. */
export function dropOldDrafts(): void {
	try {
		makeRoom("", 0);
	} catch {
		// No storage in this browser, so nothing in it.
	}
}

export function writeKeptDrafts(): void {
	if (timer) clearTimeout(timer);
	timer = null;
	// A page leaving after a logout must not put back what the logout cleared.
	if (!leavingUnasked()) {
		for (const [key, draft] of waiting) {
			try {
				const raw = JSON.stringify(draft);
				// Too long, and what was kept before stays: older text beats none.
				if (raw.length > MAX_CHARS) continue;
				makeRoom(key, raw.length);
				localStorage.setItem(key, raw);
			} catch {
				// A full or blocked store: the edit lives as long as the page.
			}
		}
	}
	waiting.clear();
}

export function keepDraft(key: string, draft: KeptDraft): void {
	waiting.set(key, draft);
	timer ??= setTimeout(writeKeptDrafts, WRITE_AFTER_MS);
}

export function dropKeptDraft(key: string): void {
	waiting.delete(key);
	try {
		localStorage.removeItem(key);
	} catch {
		// No storage in this browser, so nothing in it.
	}
}

/** A file, or a folder and all in it, is now at `to`; so are the drafts. */
export function moveKeptDrafts(peerId: string | undefined, from: string, to: string): void {
	writeKeptDrafts();
	const machine = `${PREFIX}${peerId ?? "local"}:`;
	try {
		for (const key of Object.keys(localStorage)) {
			if (!key.startsWith(machine)) continue;
			const path = key.slice(machine.length);
			if (path !== from && !path.startsWith(`${from}/`)) continue;
			const raw = localStorage.getItem(key);
			localStorage.removeItem(key);
			const moved = keptDraftKey(peerId, to + path.slice(from.length));
			if (moved && raw) localStorage.setItem(moved, raw);
		}
	} catch {
		// No storage in this browser, so nothing in it.
	}
}

export function readKeptDraft(key: string): KeptDraft | null {
	const held = waiting.get(key);
	if (held) return held;
	try {
		const kept = parse(localStorage.getItem(key));
		return kept && Date.now() - kept.at <= KEEP_MS ? kept : null;
	} catch {
		return null;
	}
}

/** Writes what is waiting as the page is hidden, the last a phone is sure to run. */
export function writeKeptDraftsOnHide(): () => void {
	const onVisibility = () => {
		if (document.visibilityState === "hidden") writeKeptDrafts();
	};
	document.addEventListener("visibilitychange", onVisibility);
	window.addEventListener("pagehide", writeKeptDrafts);
	return () => {
		document.removeEventListener("visibilitychange", onVisibility);
		window.removeEventListener("pagehide", writeKeptDrafts);
		writeKeptDrafts();
	};
}
