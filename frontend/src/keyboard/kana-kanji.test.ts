import { describe, expect, test } from "bun:test";
import { type Complete, SELF_TEST } from "../../../shared/kana-kanji";
import { type EngineSources, KanaKanji, type LoadProgress } from "./kana-kanji";

/** An engine that answers every reading with what the self-test expects, tagged. */
const engine =
	(tag: string): Complete =>
	async ({ prompt }) => ({ text: prompt.includes("キョウハイイテンキデスネ") ? SELF_TEST.expect : tag });

const server = (tag = "server"): EngineSources["server"] => async (reading) =>
	reading === SELF_TEST.reading ? [SELF_TEST.expect] : [`${tag}:${reading}`];

/** A load that never finishes: a download stalled on a phone's connection. */
const stalled = (progress?: (p: LoadProgress) => void) => {
	progress?.({ phase: "download", loaded: 1_000_000, total: 31_000_000 });
	return new Promise<Complete>(() => {});
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function converter(over: Partial<EngineSources>) {
	return new KanaKanji({
		browser: async () => engine("browser"),
		server: server(),
		graceMs: 30,
		serverOnly: () => false,
		...over,
	});
}

describe("kana-kanji engine choice", () => {
	test("a page engine that loads within the grace is used", async () => {
		const kk = converter({});
		await kk.start();
		expect(kk.state).toBe("browser");
		expect(await kk.convert("かんじ", "")).toEqual(["browser"]);
	});

	test("a stalled download hands over to the server after the grace", async () => {
		const kk = converter({ browser: stalled });
		await kk.start();
		expect(kk.state).toBe("server");
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
	});

	test("the progress of the load stays readable while the server converts", async () => {
		const kk = converter({ browser: stalled });
		await kk.start();
		expect(kk.progress).toEqual({ phase: "download", loaded: 1_000_000, total: 31_000_000 });
	});

	test("a reading typed while loading is converted on the server without waiting out the grace", async () => {
		const kk = converter({ browser: stalled, graceMs: 60_000 });
		void kk.start();
		const t0 = performance.now();
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
		expect(performance.now() - t0).toBeLessThan(1_000);
		expect(kk.state).toBe("server");
	});

	test("the first reading, starting the converter itself, does not wait out the grace either", async () => {
		const kk = converter({ browser: stalled, graceMs: 60_000 });
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
	});

	test("the page's engine takes over from the server once it has loaded", async () => {
		const load = deferred<Complete>();
		const kk = converter({ browser: () => load.promise });
		await kk.start();
		expect(kk.state).toBe("server");
		load.resolve(engine("browser"));
		await tick();
		expect(kk.state).toBe("browser");
		expect(kk.progress).toBeNull();
		expect(await kk.convert("かんじ", "")).toEqual(["browser"]);
	});

	test("a page engine that fails after the handover leaves the server converting", async () => {
		const load = deferred<Complete>();
		const kk = converter({ browser: () => load.promise });
		await kk.start();
		load.reject(new Error("wasm: out of memory"));
		await tick();
		expect(kk.state).toBe("server");
	});

	test("with neither engine, conversion is off once the page's has given up", async () => {
		const load = deferred<Complete>();
		const down: EngineSources["server"] = async () => {
			throw new Error("convert: 503");
		};
		const kk = converter({ browser: () => load.promise, server: down });
		await kk.start();
		expect(kk.state).toBe("loading");
		expect(await kk.convert("かんじ", "")).toEqual([]);
		load.reject(new Error("model: 503"));
		await tick();
		expect(kk.state).toBe("none");
	});

	test("a page engine that fails within the grace goes to the server at once", async () => {
		const kk = converter({
			browser: async () => {
				throw new Error("engine: 404");
			},
			graceMs: 60_000,
		});
		await kk.start();
		expect(kk.state).toBe("server");
	});

	test("?kanaKanji=server never loads the page's engine", async () => {
		let loaded = false;
		const kk = converter({
			browser: async () => {
				loaded = true;
				return engine("browser");
			},
			serverOnly: () => true,
		});
		await kk.start();
		expect(kk.state).toBe("server");
		expect(loaded).toBe(false);
	});
});

describe("load progress", () => {
	test("is passed on once per whole percent, and cleared when the load ends", async () => {
		const load = deferred<Complete>();
		let report!: (p: LoadProgress) => void;
		const kk = converter({
			browser: (progress) => {
				report = progress;
				return load.promise;
			},
			graceMs: 60_000,
		});
		let notified = 0;
		kk.subscribe(() => notified++);
		void kk.start();
		const before = notified;
		for (let loaded = 0; loaded <= 1_000; loaded += 1) report({ phase: "download", loaded, total: 100_000 });
		expect(notified - before).toBe(2);
		expect(kk.progress).toEqual({ phase: "download", loaded: 1_000, total: 100_000 });
		report({ phase: "start" });
		expect(kk.progress).toEqual({ phase: "start" });
		load.resolve(engine("browser"));
		await tick();
		expect(kk.progress).toBeNull();
		expect(kk.state).toBe("browser");
	});
});
