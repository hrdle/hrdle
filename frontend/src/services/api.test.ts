import { afterEach, describe, expect, test } from "bun:test";
import { fetchWithTimeout, isTransientNetworkError } from "./api";

const savedFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = savedFetch;
});

describe("isTransientNetworkError", () => {
	test.each([
		["Chromium", "Failed to fetch"],
		["WebKit", "Load failed"],
		["WebKit, in the system's words", "サーバに接続できませんでした。"],
		["Gecko", "NetworkError when attempting to fetch resource."],
	])("is a fetch that failed, however it is worded: %s", async (_engine, message) => {
		globalThis.fetch = (async () => {
			throw new TypeError(message);
		}) as unknown as typeof fetch;
		const err = await fetchWithTimeout("/api/sessions").catch((e) => e);
		expect(err.message).toBe(message);
		expect(isTransientNetworkError(err)).toBe(true);
	});

	test("is a fetch that timed out", async () => {
		globalThis.fetch = ((_url: string, init: RequestInit) =>
			new Promise((_, reject) => {
				init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
			})) as typeof fetch;
		const err = await fetchWithTimeout("/api/sessions", {}, 5).catch((e) => e);
		expect(isTransientNetworkError(err)).toBe(true);
	});

	test("is not a TypeError from a bug", () => {
		expect(isTransientNetworkError(new TypeError("undefined is not an object"))).toBe(false);
		expect(isTransientNetworkError(new Error("HTTP 500"))).toBe(false);
	});
});
