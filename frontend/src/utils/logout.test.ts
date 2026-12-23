import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { storageKey } from "./app-storage";
import { clearStoredData, KEPT_SETTINGS } from "./logout";
import { clearSpaceOrigins, rememberSpaceOrigin, SPACE_ORIGINS_KEY } from "./space-origins";

const real = { fetch: globalThis.fetch, window: globalThis.window };

/** Keys are own properties, as in a browser, which is how they are listed. */
function fakeStorage() {
	const methods: Record<string, unknown> & ThisType<Record<string, string>> = {
		getItem(k: string) { return this[k] ?? null; },
		setItem(k: string, v: string) { this[k] = v; },
		removeItem(k: string) { delete this[k]; },
		clear() { for (const k of Object.keys(this)) delete this[k]; },
	};
	return Object.create(methods);
}

beforeEach(() => {
	Object.assign(globalThis, {
		localStorage: fakeStorage(),
		sessionStorage: fakeStorage(),
		window: { location: { href: "https://host:5924/" } },
	});
});
afterEach(() => {
	Object.assign(globalThis, real);
	Reflect.deleteProperty(globalThis, "localStorage");
	Reflect.deleteProperty(globalThis, "sessionStorage");
});

test("logging out leaves the listed settings and nothing else", () => {
	for (const s of KEPT_SETTINGS) localStorage.setItem(storageKey(s), "x");
	for (const s of ["token", "input-history", "file-recent-dirs", "terminal-font-size-session:1", "a-key-added-later"])
		localStorage.setItem(storageKey(s), "x");
	localStorage.setItem("another-app", "x");
	clearStoredData();
	expect(Object.keys(localStorage).sort()).toEqual(KEPT_SETTINGS.map(storageKey).sort());
});

test("every kept setting is one the app still has", () => {
	const src = join(import.meta.dir, "..");
	const code = readdirSync(src, { recursive: true, encoding: "utf8" })
		.filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.") && !f.endsWith("logout.ts"))
		.map((f) => readFileSync(join(src, f), "utf8"))
		.join("\n");
	expect(KEPT_SETTINGS.filter((s) => !code.includes(`storageKey("${s}")`))).toEqual([]);
});

test("a spaces origin that does not answer is asked again, and one that did is not", async () => {
	rememberSpaceOrigin("https://host:5926/_auth?t=1");
	rememberSpaceOrigin("https://host:5926/_auth?t=2");
	rememberSpaceOrigin("https://peer:5926/_auth?t=3");
	clearStoredData();
	const asked: string[] = [];
	let peerUp = false;
	globalThis.fetch = (async (url: string) => {
		asked.push(url);
		if (url.includes("peer") && !peerUp) throw new TypeError("Failed to fetch");
		return new Response();
	}) as unknown as typeof fetch;
	await clearSpaceOrigins();
	expect(asked.sort()).toEqual(["https://host:5926/_logout", "https://peer:5926/_logout"]);
	asked.length = 0;
	peerUp = true;
	await clearSpaceOrigins();
	await clearSpaceOrigins();
	expect(asked).toEqual(["https://peer:5926/_logout"]);
	expect(localStorage.getItem(SPACE_ORIGINS_KEY)).toBeNull();
});
