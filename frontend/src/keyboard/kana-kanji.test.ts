import { describe, expect, test } from "bun:test";
import { type Complete, SELF_TEST } from "../../../shared/kana-kanji";
import { DownloadError, type EngineSources, KanaKanji, type LoadProgress, readBody } from "./kana-kanji";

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

describe("recovering (review of #984)", () => {
	test("a server down with the connection is asked again once it is back, while the page's engine never settles", async () => {
		let up = false;
		let calls = 0;
		const kk = converter({
			browser: stalled,
			server: async (reading) => {
				calls++;
				if (!up) throw new Error("convert: aborted");
				return server()(reading, "", false);
			},
			serverRetryMs: 20,
		});
		await kk.start();
		expect(kk.state).toBe("loading");
		expect(await kk.convert("かんじ", "")).toEqual([]);
		up = true;
		await tick(30);
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
		expect(kk.state).toBe("server");
		expect(calls).toBeGreaterThan(1);
	});

	test("a server conversion that fails once does not load a second page engine", async () => {
		let loads = 0;
		let fail = false;
		const kk = converter({
			browser: (progress) => {
				loads++;
				return stalled(progress);
			},
			server: async (reading, before, more) => {
				if (fail && reading !== SELF_TEST.reading) {
					fail = false;
					throw new Error("convert: 502");
				}
				return server()(reading, before, more);
			},
			serverRetryMs: 0,
			browserRetryMs: 0,
		});
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
		fail = true;
		expect(await kk.convert("かんじ", "")).toEqual([]);
		// The next reading goes to the server again rather than waiting out a minute as kana.
		expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
		expect(loads).toBe(1);
	});

	test("a page engine ready before the server's check answers is used at once", async () => {
		const kk = converter({
			browser: async () => {
				await tick(20);
				return engine("browser");
			},
			server: async (reading, before, more) => {
				await tick(800);
				return server()(reading, before, more);
			},
			graceMs: 60_000,
		});
		const t0 = performance.now();
		expect(await kk.convert("かんじ", "")).toEqual(["browser"]);
		expect(performance.now() - t0).toBeLessThan(400);
	});

	test("a page engine whose download failed is fetched again after a wait that doubles", async () => {
		let loads = 0;
		const kk = converter({
			browser: async () => {
				loads++;
				throw new DownloadError("model: 503");
			},
			browserRetryMs: 20,
		});
		await kk.start();
		expect(loads).toBe(1);
		await kk.convert("かんじ", "");
		expect(loads).toBe(1);
		await tick(30);
		await kk.convert("かんじ", "");
		expect(loads).toBe(2);
		await tick(30);
		await kk.convert("かんじ", "");
		expect(loads).toBe(2);
		await tick(20);
		await kk.convert("かんじ", "");
		expect(loads).toBe(3);
	});

	test("a page engine that would not start, or answered wrongly, is not loaded again and its model is dropped", async () => {
		for (const browser of [
			async () => {
				throw new Error("WllamaError: Failed to load model");
			},
			async (): Promise<Complete> => async () => ({ text: "wrong" }),
		]) {
			let loads = 0;
			let forgot = 0;
			const kk = converter({
				browser: () => {
					loads++;
					return browser();
				},
				browserRetryMs: 0,
				forget: async () => {
					forgot++;
				},
			});
			await kk.start();
			for (let i = 0; i < 3; i++) {
				await tick(5);
				expect(await kk.convert("かんじ", "")).toEqual(["server:かんじ"]);
			}
			expect(loads).toBe(1);
			expect(forgot).toBe(1);
			expect(kk.state).toBe("server");
		}
	});
});

describe("preloading", () => {
	test("a failed download never reads as unavailable while the server is being asked", async () => {
		const kk = converter({
			browser: async () => {
				throw new DownloadError("model: 503");
			},
		});
		const states: string[] = [];
		kk.subscribe(() => states.push(kk.state));
		kk.preload();
		await tick(10);
		expect(states).not.toContain("none");
		expect(kk.state).toBe("server");
	});

	test("a failed download is fetched again without anything being typed", async () => {
		let loads = 0;
		const waits: number[] = [];
		let retry: () => void = () => {};
		const kk = converter({
			browser: async () => {
				if (++loads < 3) throw new DownloadError("model: 503");
				return engine("browser");
			},
			browserRetryMs: 10,
			later: (run, ms) => {
				waits.push(ms);
				retry = run;
			},
		});
		kk.preload();
		await tick(5);
		expect(kk.downloadFailed).toBe(true);
		expect(kk.state).toBe("server");
		retry();
		await tick();
		retry();
		await tick();
		expect(waits).toEqual([10, 20]);
		expect(kk.downloadFailed).toBe(false);
		expect(kk.state).toBe("browser");
	});

	test("an engine that does not work here is not fetched on the next visit until something is typed", async () => {
		let broken = false;
		let loads = 0;
		const visit = () =>
			converter({
				browser: async () => {
					loads++;
					throw new Error("WllamaError: Failed to load model");
				},
				broken: { get: () => broken, set: (b) => (broken = b) },
			});
		const first = visit();
		first.preload();
		await tick(5);
		expect(broken).toBe(true);
		expect(first.downloadFailed).toBe(false);
		const second = visit();
		second.preload();
		await tick(5);
		expect(loads).toBe(1);
		expect(second.state).toBe("idle");
		expect(await second.convert("かんじ", "")).toEqual(["server:かんじ"]);
		expect(loads).toBe(2);
	});
});

describe("preloading, after the review of #1000", () => {
	test("a browser that could not keep the last download loads it only once something is typed", async () => {
		let loads = 0;
		const kk = converter({
			browser: async () => {
				loads++;
				return engine("browser");
			},
			notKept: () => true,
		});
		kk.preload();
		await tick(5);
		expect(loads).toBe(0);
		await kk.convert("かんじ", "");
		expect(loads).toBe(1);
	});

	test("the wait between tries stops doubling at a quarter of an hour", async () => {
		const waits: number[] = [];
		let retry: () => void = () => {};
		const kk = converter({
			browser: async () => {
				throw new DownloadError("model: 503");
			},
			later: (run, ms) => {
				waits.push(ms / 60_000);
				retry = run;
			},
		});
		kk.preload();
		for (let i = 0; i < 6; i++) {
			await tick();
			retry();
		}
		await tick();
		expect(waits).toEqual([1, 2, 4, 8, 15, 15, 15]);
	});

	test("a retry overtaken by a typed reading's own try does not start another", async () => {
		let loads = 0;
		const retries: (() => void)[] = [];
		const kk = converter({
			browser: async () => {
				loads++;
				throw new DownloadError("model: 503");
			},
			browserRetryMs: 5,
			later: (run) => retries.push(run),
		});
		kk.preload();
		await tick(10);
		await kk.convert("かんじ", "");
		expect(loads).toBe(2);
		retries[0]();
		await tick();
		expect(loads).toBe(2);
		retries[1]();
		await tick();
		expect(loads).toBe(3);
	});
});

describe("readBody", () => {
	test("gives up on a body that stops arriving, and counts what came", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(1_000));
			},
		});
		let got = 0;
		await expect(readBody(new Response(body), (n) => (got += n), 30)).rejects.toThrow("download: nothing for 30ms");
		expect(got).toBe(1_000);
	});

	test("reads a body that keeps arriving, however slowly in all", async () => {
		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				for (let i = 0; i < 5; i++) {
					await tick(10);
					controller.enqueue(new Uint8Array(100));
				}
				controller.close();
			},
		});
		const blob = await readBody(new Response(body), () => {}, 30);
		expect(blob.size).toBe(500);
	});
});
