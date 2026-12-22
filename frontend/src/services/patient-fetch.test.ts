import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { isTransientNetworkError } from "./api";
import { fetchWhileAnswering } from "./patient-fetch";

const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
let list: () => Promise<Response>;
let probe: () => Promise<Response>;
let asked: { list: number; probe: number };

/** A request that ends only when it is given up. */
const never = () => new Promise<Response>(() => {});
const ok = async () => new Response("[]");
const after = (ms: number) => () => new Promise<Response>((r) => setTimeout(() => r(new Response("[]")), ms));

beforeEach(() => {
	asked = { list: 0, probe: 0 };
	globalThis.localStorage = { getItem: () => null } as unknown as Storage;
	globalThis.fetch = ((url: string, init: RequestInit) => {
		const isList = url.includes("/api/sessions");
		asked[isList ? "list" : "probe"]++;
		return new Promise<Response>((resolve, reject) => {
			init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
			(isList ? list : probe)().then(resolve, reject);
		});
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = saved.fetch;
	globalThis.localStorage = saved.localStorage;
});

const go = (signal = new AbortController().signal) =>
	fetchWhileAnswering("/api/sessions", signal, { probeEveryMs: 10, probeTimeoutMs: 20, attemptMs: 200 });

describe("fetchWhileAnswering", () => {
	test("waits for a slow answer while the server answers others", async () => {
		list = after(100);
		probe = async () => new Response("", { status: 500 });
		expect((await go()).ok).toBe(true);
		expect(asked.list).toBe(1);
		expect(asked.probe).toBeGreaterThan(2);
	});

	test("fails as a network error once the server answers nothing", async () => {
		list = never;
		probe = never;
		const start = Date.now();
		const err = await go().catch((e) => e);
		expect(isTransientNetworkError(err)).toBe(true);
		expect(Date.now() - start).toBeLessThan(150);
	});

	test("asks again where the connection was lost and the server is there", async () => {
		list = () => (asked.list === 1 ? never() : ok());
		probe = ok;
		expect((await go()).ok).toBe(true);
		expect(asked.list).toBe(2);
	});

	test("stops when it is called off, probes and all", async () => {
		list = never;
		probe = ok;
		const off = new AbortController();
		const waiting = go(off.signal).catch((e) => e);
		setTimeout(() => off.abort(), 30);
		expect((await waiting).name).toBe("AbortError");
		const { probe: probes } = asked;
		await new Promise((r) => setTimeout(r, 50));
		expect(asked).toEqual({ list: 1, probe: probes });
	});
});
