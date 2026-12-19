import type { FileContent } from "../../../../shared/types";

/** What is on disk when it is no longer the version being edited. */
export interface DiskVersion {
	hash: string | null;
	content: string;
}

/**
 * A file being edited, held by the viewer rather than by the editor.
 *
 * The viewer draws the editor in a different place on each side of its
 * two-pane breakpoint, so crossing it (a tablet turned, a window narrowed)
 * mounts a new editor. Whatever the editor held itself was lost there and
 * re-read from the file; this is the part that must outlive that.
 */
export interface EditorDraft {
	path: string;
	/** The text as last read or saved: what `content` is unsaved against. */
	original: string;
	/** The hash `original` was read or saved with, sent back on save. */
	baseHash: string | null;
	content: string;
	/** The file on disk, when it has moved on from `baseHash`. */
	disk: DiskVersion | null;
}

export function draftFromFile(file: FileContent): EditorDraft {
	return {
		path: file.path,
		original: file.content,
		baseHash: file.hash ?? null,
		content: file.content,
		disk: null,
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
): EditorDraft | null {
	if (!editing || !file) return null;
	if (held && held.path === file.path) return held;
	return draftFromFile(file);
}

export function isDirty(draft: EditorDraft | null): boolean {
	return draft !== null && draft.content !== draft.original;
}

/** A poll of the disk: a conflict only when it differs from the base. */
export function withDisk(draft: EditorDraft, now: DiskVersion): EditorDraft {
	const disk = now.hash === draft.baseHash ? null : now;
	if (disk === null && draft.disk === null) return draft;
	return { ...draft, disk };
}

/**
 * A save of `sent` that the server accepted as `hash`. What was typed while
 * the save was in flight stays, unsaved against what was sent.
 */
export function withSaved(draft: EditorDraft, sent: string, hash: string): EditorDraft {
	return { ...draft, original: sent, baseHash: hash, disk: null };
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
