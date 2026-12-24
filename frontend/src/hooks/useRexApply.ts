import { useCallback, useState } from "react";
import { API_BASE, authFetch } from "../services/api";

const POLL_MS = 2000;
/** Long enough for the installer on a slow link; short of forever. */
const POLL_LIMIT_MS = 15 * 60 * 1000;

/** Asked for rather than pushed, so a reload mid-update can still find out how it went. */
async function waitForRexApply(): Promise<string | null> {
	const deadline = Date.now() + POLL_LIMIT_MS;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
		try {
			const res = await authFetch(`${API_BASE}/api/rex/apply-status`);
			if (!res.ok) continue;
			const body = await res.json();
			if (!body.applying) return (body.error as string | null) ?? null;
		} catch {
			// The restart can drop the connection for a moment; keep asking.
		}
	}
	return null;
}

/**
 * Update or restart this server's Rex. Restarting it ends every pane's
 * program, so callers ask first: the dashboard's notice and Settings both put
 * a Dialog in front of `apply`.
 */
export function useRexApply(onApplied?: () => void) {
	const [applying, setApplying] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const apply = useCallback(async () => {
		setApplying(true);
		setError(null);
		try {
			const res = await authFetch(`${API_BASE}/api/rex/apply-update`, { method: "POST" });
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				throw new Error(body.error || `HTTP ${res.status}`);
			}
			const failure = await waitForRexApply();
			if (failure) throw new Error(failure);
			onApplied?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setApplying(false);
		}
	}, [onApplied]);

	return { apply, applying, error };
}
