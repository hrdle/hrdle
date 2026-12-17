import { authFetch } from "../services/api";

export type FileProbe =
	| { state: "ready"; size: number | null }
	/** Gone, or somewhere the server does not read. It answers both the same way. */
	| { state: "missing" }
	/** Nobody answered for it: offline, a peer that is down, a login that ran out. */
	| { state: "unreachable" };

/** What a one-byte range request says about the file. */
export function probeResult(status: number, contentRange: string | null): FileProbe {
	if (status === 200 || status === 206) {
		const total = /\/(\d+)$/.exec(contentRange ?? "")?.[1];
		return { state: "ready", size: total ? Number(total) : null };
	}
	// An empty file has no first byte to give.
	if (status === 416) return { state: "ready", size: 0 };
	if (status === 400 || status === 403 || status === 404) return { state: "missing" };
	return { state: "unreachable" };
}

/** Whether a file is there and how big it is, for the price of one byte. */
export async function probeFile(url: string): Promise<FileProbe> {
	try {
		const res = await authFetch(url, {
			headers: { Range: "bytes=0-0" },
			cache: "no-store",
		});
		void res.body?.cancel();
		return probeResult(res.status, res.headers.get("Content-Range"));
	} catch {
		return { state: "unreachable" };
	}
}

/** Kept under the server's six hours, so a cached URL still has time left to play. */
const TICKET_REUSE_MS = 3 * 60 * 60 * 1000;
const ticketed = new Map<string, { src: string; at: number }>();

/**
 * The URL a media element can load. Without a login that is the file's own;
 * with one it carries a ticket, since an element sends no token.
 */
export async function mediaUrl(url: string, loggedIn: boolean): Promise<string | null> {
	if (!loggedIn) return url;
	// The same ticket while it is good: a new one is a new URL, and a picture
	// scrolled back to would be downloaded again.
	const known = ticketed.get(url);
	if (known && Date.now() - known.at < TICKET_REUSE_MS) return known.src;
	try {
		const res = await authFetch("/api/files/ticket", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ url }),
		});
		if (!res.ok) return null;
		const { ticket } = (await res.json()) as { ticket: string };
		const src = `${url}&ticket=${encodeURIComponent(ticket)}`;
		ticketed.set(url, { src, at: Date.now() });
		return src;
	} catch {
		return null;
	}
}
