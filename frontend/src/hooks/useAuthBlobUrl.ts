import { useEffect, useState } from "react";
import { authFetch } from "../services/api";

/**
 * Fetches a URL with the Bearer auth token, exposes the body as a same-origin
 * blob: URL, and revokes the URL when the input changes or the component
 * unmounts. Returns `null` while loading or on error.
 *
 * The `/api/files/raw|download` routes sit behind header-only auth, so an
 * `<img src>` / `<a href>` cannot reach them when HRDLE_PASSWORD is set. This
 * hook fixes that without changing server semantics by routing the actual GET
 * through authFetch.
 */
export function useAuthBlobUrl(
	url: string | null | undefined,
	timeoutMs = 300_000,
): string | null {
	const [loaded, setLoaded] = useState<{ url: string; blobUrl: string } | null>(null);

	useEffect(() => {
		if (!url) return;
		const controller = new AbortController();
		const { signal } = controller;
		let created: string | null = null;

		(async () => {
			try {
				const res = await authFetch(url, { signal }, timeoutMs);
				if (!res.ok || !res.body) return;
				// authFetch lets go of the signal once the headers are in; the pipe
				// is what stops a body nobody waits for from taking the bandwidth.
				const body = res.body.pipeThrough(new TransformStream(), { signal });
				const blob = await new Response(body, { headers: res.headers }).blob();
				if (signal.aborted) return;
				created = URL.createObjectURL(blob);
				setLoaded({ url, blobUrl: created });
			} catch {
				// Not loaded is what the caller is told, whatever the reason.
			}
		})();

		return () => {
			controller.abort();
			if (created) URL.revokeObjectURL(created);
		};
	}, [url, timeoutMs]);

	// The last file's blob is still in state on the render that switches files.
	return loaded && loaded.url === url ? loaded.blobUrl : null;
}
