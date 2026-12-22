/**
 * The page loads on which drawing the cells failed, so that a device where it
 * keeps failing is not shown the failure on every load. Pure, over the string
 * that is stored.
 */
export interface Failures {
	version: string;
	/** When each load that failed did, the latest last. */
	at: number[];
}

/** Failing this often in a row, the next loads start on xterm.js. */
const IN_A_ROW = 2;
/** For this long: a driver or a browser may have been updated by then. */
const HELD_MS = 24 * 60 * 60 * 1000;

function parse(stored: string | null, version: string, now: number): number[] {
	try {
		const f = JSON.parse(stored ?? "") as Failures;
		if (f.version !== version || !Array.isArray(f.at)) return [];
		return f.at.filter((t) => typeof t === "number" && t <= now && now - t < HELD_MS);
	} catch {
		return [];
	}
}

export function keepsFailing(stored: string | null, version: string, now: number): boolean {
	return parse(stored, version, now).length >= IN_A_ROW;
}

export function withFailure(stored: string | null, version: string, now: number): string {
	return JSON.stringify({ version, at: [...parse(stored, version, now), now].slice(-IN_A_ROW) } satisfies Failures);
}
