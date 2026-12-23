import { storageKey } from "./app-storage";

/**
 * The origins this browser opened a space on: this server's spaces port, and a
 * peer's. Each keeps a login cookie no script can read or remove, and whatever
 * its spaces stored, so logging out has to ask each of them to clear it.
 */
export const SPACE_ORIGINS_KEY = storageKey("space-origins");

function read(): string[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(SPACE_ORIGINS_KEY) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
	} catch {
		return [];
	}
}

function write(origins: string[]) {
	try {
		if (origins.length) localStorage.setItem(SPACE_ORIGINS_KEY, JSON.stringify(origins));
		else localStorage.removeItem(SPACE_ORIGINS_KEY);
	} catch {
		// No storage, so nothing to come back to.
	}
}

export function rememberSpaceOrigin(url: string): void {
	const { origin } = new URL(url, window.location.href);
	const known = read();
	if (!known.includes(origin)) write([...known, origin]);
}

/** Clears each origin's cookie and storage. One that does not answer stays listed, for the next load without a login. */
export async function clearSpaceOrigins(): Promise<void> {
	await Promise.all(
		read().map(async (origin) => {
			try {
				// Opaque, because it is another origin; its headers still take effect.
				await fetch(`${origin}/_logout`, { method: "POST", mode: "no-cors", credentials: "include", keepalive: true });
			} catch {
				return;
			}
			write(read().filter((o) => o !== origin));
		}),
	);
}
