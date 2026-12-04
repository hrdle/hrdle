import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { MainSettingsResponse } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";

export type MainUpdateResult =
	| { ok: true; settings: MainSettingsResponse }
	| { ok: false; error: string };

export async function fetchMainSettings(): Promise<MainSettingsResponse | null> {
	try {
		const res = await authFetch(`${API_BASE}/api/main`);
		return res.ok ? ((await res.json()) as MainSettingsResponse) : null;
	} catch {
		return null;
	}
}

/**
 * One copy for the page: the settings screen switches the main on, and the
 * session bars that offer its spaces have to hear about it without a reload.
 */
let current: MainSettingsResponse | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: MainSettingsResponse | null): void {
	current = next;
	for (const listener of listeners) listener();
}

/**
 * Read the setting again. The workspace id changes when the server makes the
 * main anew, so whatever addresses the main by id reads it at the moment of use.
 */
export async function refreshMainSettings(): Promise<MainSettingsResponse | null> {
	const next = await fetchMainSettings();
	if (next) set(next);
	return next;
}

function load(): Promise<void> {
	loading ??= fetchMainSettings().then((s) => {
		set(s);
	});
	return loading;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The server's main setting. Null until read, and when the server cannot say. */
export function useMainSettings() {
	const settings = useSyncExternalStore(subscribe, () => current);

	useEffect(() => {
		void load();
	}, []);

	const update = useCallback(
		async (body: { enabled: boolean; folder?: string }): Promise<MainUpdateResult> => {
			try {
				const res = await authFetch(`${API_BASE}/api/main`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok) {
					return { ok: false, error: typeof data?.error === "string" ? data.error : `HTTP ${res.status}` };
				}
				set(data as MainSettingsResponse);
				return { ok: true, settings: data as MainSettingsResponse };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
		[],
	);

	return { settings, update };
}

/** Whether the spaces list has anywhere to come from on this server. */
export function useSpacesAvailable(): boolean {
	const { settings } = useMainSettings();
	return !!settings?.available && settings.enabled;
}
