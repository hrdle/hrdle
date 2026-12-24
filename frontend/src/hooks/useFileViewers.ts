import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ViewerSummary, ViewersResponse } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";
import { useMainSettings } from "./useMainSettings";

/**
 * The viewers in this server's main folder. Always this server's, a peer's
 * file included: the viewer is chosen where the person is, and the file's
 * bytes are already in this page.
 */

const EMPTY: ViewerSummary[] = [];
let current: ViewerSummary[] = EMPTY;
const listeners = new Set<() => void>();

async function refresh(): Promise<void> {
	try {
		const res = await authFetch(`${API_BASE}/api/main/viewers`);
		const next = res.ok ? ((await res.json()) as ViewersResponse).viewers : EMPTY;
		current = next.length ? next : EMPTY;
	} catch {
		return;
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useFileViewers() {
	const { settings } = useMainSettings();
	const on = !!settings?.available && settings.enabled;
	const viewers = useSyncExternalStore(subscribe, () => current);

	useEffect(() => {
		if (on) void refresh();
	}, [on]);

	// The main writes a viewer while the person waits, so the menu reads again when it opens.
	const reload = useCallback(() => {
		if (on) void refresh();
	}, [on]);

	return { viewers: on ? viewers : EMPTY, reload };
}
