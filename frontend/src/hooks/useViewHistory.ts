import { useCallback, useEffect, useRef } from "react";
import type { FileChange } from "../../../shared/types";

export type ViewMode = "browser" | "file" | "changes" | "diff";
export type ListMode = "browser" | "changes";

export interface SelectedGitDiff {
	path: string;
	diff: string;
}

export interface ViewHistoryState {
	viewMode: ViewMode;
	listMode: ListMode;
	selectedChange: FileChange | null;
	selectedGitDiff: SelectedGitDiff | null;
}

interface UseViewHistoryOptions {
	/** Restore a prior view when the user navigates back. */
	onRestore: (state: ViewHistoryState) => void;
	/** Close the viewer when there is no history left to pop. */
	onClose: () => void;
	/**
	 * Whether this viewer is the one on screen. A viewer is kept mounted per
	 * directory, so several of these hooks are listening at once; every one of
	 * them takes the back gesture in the capture phase and stops it there, so a
	 * hidden one that registered first would swallow every back meant for the
	 * visible one, and its back button would do nothing at all.
	 */
	active?: boolean;
	/**
	 * Asked before a back gesture restores `prev` (null: closes the viewer).
	 * Returning true keeps the view on screen: the browser has already stepped
	 * back by then, so the step is put back, and a later `handleBack` takes it.
	 */
	holdBack?: (prev: ViewHistoryState | null) => boolean;
	/** Whether Escape steps back. Off while a text field owns the key. */
	escapeGoesBack?: boolean;
}

/**
 * Back-navigation for the file viewer: an in-memory view stack synced with
 * `window.history` so the browser/OS back gesture, the in-app back button, and
 * Escape all step backward through views (and finally close the viewer).
 *
 * The stack lives in a ref to survive React strict-mode double-invocation and
 * re-renders; callbacks are read via refs so listeners bind once for the
 * component's lifetime.
 */
export function useViewHistory({
	onRestore,
	onClose,
	active = true,
	holdBack,
	escapeGoesBack = true,
}: UseViewHistoryOptions) {
	// null is the step that closes the viewer, put back by a held gesture.
	const historyRef = useRef<(ViewHistoryState | null)[]>([]);

	const onRestoreRef = useRef(onRestore);
	onRestoreRef.current = onRestore;
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const activeRef = useRef(active);
	activeRef.current = active;
	const holdBackRef = useRef(holdBack);
	holdBackRef.current = holdBack;
	const escapeRef = useRef(escapeGoesBack);
	escapeRef.current = escapeGoesBack;

	const pushToHistory = useCallback((state: ViewHistoryState) => {
		historyRef.current.push(state);
		window.history.pushState({ fileViewer: true }, "", window.location.href);
	}, []);

	const handleBack = useCallback(() => {
		if (historyRef.current.length === 0) {
			onCloseRef.current();
			return;
		}
		window.history.back();
	}, []);

	// Browser back gesture / back button. Capture phase so this runs BEFORE
	// App.tsx's bubble-phase handler.
	useEffect(() => {
		const handlePopState = (e: PopStateEvent) => {
			if (!activeRef.current) return;
			const prev = historyRef.current.pop();
			e.stopImmediatePropagation();
			if (holdBackRef.current?.(prev ?? null)) {
				historyRef.current.push(prev ?? null);
				window.history.pushState({ fileViewer: true }, "", window.location.href);
				return;
			}
			if (prev) {
				onRestoreRef.current(prev);
			} else {
				onCloseRef.current();
			}
		};

		window.addEventListener("popstate", handlePopState, true);
		return () => window.removeEventListener("popstate", handlePopState, true);
	}, []);

	// Escape always goes back.
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.isComposing && activeRef.current && escapeRef.current) {
				handleBack();
			}
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [handleBack]);

	// Cleanup remaining history entries on unmount (e.g. close button).
	useEffect(() => {
		return () => {
			const remaining = historyRef.current.length;
			historyRef.current = [];
			if (remaining > 0) {
				window.history.go(-remaining);
			}
		};
	}, []);

	return { pushToHistory, handleBack };
}
