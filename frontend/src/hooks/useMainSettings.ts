import { useCallback, useEffect, useState } from "react";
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

/** The server's main setting. Null until read, and when the server cannot say. */
export function useMainSettings() {
	const [settings, setSettings] = useState<MainSettingsResponse | null>(null);

	useEffect(() => {
		let cancelled = false;
		fetchMainSettings().then((s) => {
			if (!cancelled) setSettings(s);
		});
		return () => {
			cancelled = true;
		};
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
				setSettings(data as MainSettingsResponse);
				return { ok: true, settings: data as MainSettingsResponse };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
		[],
	);

	return { settings, update };
}
