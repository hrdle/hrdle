import type { FileContent } from "../../../../shared/types";
import { dropKeptDraft, type KeptDraft, keepDraft } from "./kept-drafts";

/** What is on disk when it is no longer the version being edited. */
export interface DiskVersion {
	hash: string | null;
	content: string;
}

/**
 * A file being edited, held by the viewer rather than by the editor.
 *
 * The viewer draws its editor in a different place on each side of its
 * two-pane breakpoint, so crossing it (a phone turned, a window narrowed)
 * mounts a new editor. This is what the new editor picks up.
 */
export interface EditorDraft {
	/** Which opening of the file this is. A save or a poll answers the
	 *  session that started it, never a later opening of the same path. */
	session: number;
	path: string;
	/** Where this browser keeps it past the page, or null when it does not. */
	keptAs: string | null;
	/** The text as last read or saved: what `content` is unsaved against. */
	original: string;
	/** The hash `original` was read or saved with, sent back on save. */
	baseHash: string | null;
	content: string;
	/** The file on disk, when it has moved on from `baseHash`. */
	disk: DiskVersion | null;
	saving: boolean;
	/** Why the last save failed, when it did. */
	saveError: string | null;
}

let nextSession = 1;

/**
 * `kept` is the edit a page that has gone left behind. It goes on from the
 * version it began with, so a file changed since shows as a conflict.
 */
export function draftFromFile(
	file: FileContent,
	keptAs: string | null = null,
	kept: KeptDraft | null = null,
): EditorDraft {
	const hash = file.hash ?? null;
	const baseHash = kept ? kept.baseHash : hash;
	return {
		session: nextSession++,
		path: file.path,
		keptAs,
		original: file.content,
		baseHash,
		content: kept ? kept.content : file.content,
		disk: baseHash === hash ? null : { hash, content: file.content },
		saving: false,
		saveError: null,
	};
}

/**
 * The draft for `file` while it is being edited: the one held, when it is for
 * the same path, else a fresh one. A re-read of the same file (its object is
 * replaced) keeps the draft; only another path starts over.
 */
export function draftFor(
	held: EditorDraft | null,
	file: FileContent | null,
	editing: boolean,
	keptAs: string | null = null,
	kept: KeptDraft | null = null,
): EditorDraft | null {
	if (!editing || !file) return null;
	if (held && held.path === file.path) return held;
	return draftFromFile(file, keptAs, kept);
}

export function isDirty(draft: EditorDraft | null): boolean {
	return draft !== null && draft.content !== draft.original;
}

/**
 * A poll of the disk, started when the draft's base was `readAgainst`. A poll
 * that a save overtook compares the disk before the save with the hash after
 * it, so it is dropped rather than shown as someone else's change.
 */
export function withDisk(
	draft: EditorDraft,
	now: DiskVersion,
	readAgainst: string | null,
): EditorDraft {
	if (draft.baseHash !== readAgainst) return draft;
	const disk = now.hash === draft.baseHash ? null : now;
	if (disk === null && draft.disk === null) return draft;
	return { ...draft, disk };
}

/**
 * A save of `sent` that the server accepted as `hash`. What was typed while
 * the save was in flight stays, unsaved against what was sent.
 */
export function withSaved(draft: EditorDraft, sent: string, hash: string): EditorDraft {
	return { ...draft, original: sent, baseHash: hash, disk: null, saving: false };
}

/** Throw the edits away for what is on disk now. */
export function withDiskTaken(draft: EditorDraft): EditorDraft {
	if (!draft.disk) return draft;
	return {
		...draft,
		original: draft.disk.content,
		content: draft.disk.content,
		baseHash: draft.disk.hash,
		disk: null,
	};
}

/**
 * Where the viewer keeps the draft. Outside React state so that a keystroke
 * re-renders the editor alone, not the viewer and its file list: with a few
 * hundred entries listed, that costs about three times as much per key.
 */
export class DraftStore {
	private draft: EditorDraft | null = null;
	private readonly listeners = new Set<() => void>();

	get = (): EditorDraft | null => this.draft;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	/**
	 * Track what is being edited, called while the viewer renders. Subscribers
	 * are not told: a new draft gets a new session, and the editor showing it
	 * is mounted fresh under that key and reads it as it mounts.
	 */
	follow(
		file: FileContent | null,
		editing: boolean,
		keptAs: string | null = null,
		kept: KeptDraft | null = null,
	): EditorDraft | null {
		this.draft = draftFor(this.draft, file, editing, keptAs, kept);
		return this.draft;
	}

	/** The person threw the edit away, so the browser forgets it too. */
	discard(): void {
		if (this.draft?.keptAs) dropKeptDraft(this.draft.keptAs);
	}

	/** Apply `update` to the draft, if it is still the `session` given. */
	update(session: number, update: (draft: EditorDraft) => EditorDraft): void {
		const draft = this.draft;
		if (!draft || draft.session !== session) return;
		const next = update(draft);
		if (next === draft) return;
		this.draft = next;
		if (next.keptAs) {
			if (!isDirty(next)) dropKeptDraft(next.keptAs);
			else if (next.content !== draft.content || next.baseHash !== draft.baseHash) {
				keepDraft(next.keptAs, { content: next.content, baseHash: next.baseHash, at: Date.now() });
			}
		}
		for (const listener of this.listeners) listener();
	}
}
