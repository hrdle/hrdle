import { useSyncExternalStore } from "react";
import {
	type Complete,
	type CompletionResult,
	KANA_KANJI_LOAD,
	CONTEXT_CHARS,
	KANA_KANJI_MODEL,
	MAX_READING,
	SELF_TEST,
	convertReading,
	moreCandidates,
	passesSelfTest,
	stopStrings,
} from "../../../shared/kana-kanji";
import { API_BASE, authFetch } from "../services/api";
import { storageKey } from "../utils/app-storage";
import type { Converter } from "./SoftKeyboard";

/**
 * Where conversion runs: in this page (`browser`), on the server when the
 * page's engine could not start or answered its self-test wrongly, or
 * nowhere, when a reading commits as kana.
 */
export type EngineState = "idle" | "loading" | "browser" | "server" | "none";

/** How far the page's engine has got: its downloads, then starting it. */
export type LoadProgress = { phase: "download"; loaded: number; total: number } | { phase: "start" };

const MODEL_CACHE = storageKey("keyboard-model");

/**
 * How long the page's engine is waited for before the server converts. It
 * goes on loading behind and takes over once it passes its self-test; a
 * download that stalls on a phone's connection never fails, it only waits.
 */
const BROWSER_GRACE_MS = 6_000;

export function percentOf(p: Extract<LoadProgress, { phase: "download" }>): number {
	return p.total ? Math.floor((p.loaded / p.total) * 100) : 0;
}

/**
 * A download that did not arrive whole: the one failure of the page's engine
 * worth trying again, since the next connection may well be better. An engine
 * that would not start or answered wrongly does the same next time.
 */
export class DownloadError extends Error {}

async function download(url: string, what: string): Promise<Response> {
	let res: Response;
	try {
		res = await authFetch(url);
	} catch (err) {
		throw new DownloadError(`${what}: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (!res.ok) throw new DownloadError(`${what}: ${res.status}`);
	return res;
}

/**
 * A download that has stopped arriving is given up, so that the page's engine
 * can be loaded again later: a fetch whose body never ends never fails.
 */
const STALL_MS = 30_000;

/** The body, reporting each piece as it arrives. */
export async function readBody(res: Response, onBytes: (n: number) => void, stallMs = STALL_MS): Promise<Blob> {
	if (!res.body) {
		const blob = await res.blob();
		onBytes(blob.size);
		return blob;
	}
	const reader = res.body.getReader();
	const parts: Uint8Array[] = [];
	for (;;) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stalled = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new DownloadError(`download: nothing for ${stallMs}ms`)), stallMs);
		});
		const { done, value } = await Promise.race([reader.read(), stalled])
			.catch((err) => {
				void reader.cancel().catch(() => {});
				throw err;
			})
			.finally(() => clearTimeout(timer));
		if (done) break;
		parts.push(value);
		onBytes(value.byteLength);
	}
	return new Blob(parts as BlobPart[]);
}

/** A page engine whose download failed is fetched again no sooner than this, then twice as long each time: it is 31MB. */
const RETRY_AFTER_MS = 60_000;

/** The model, from this browser's cache when it has been fetched before. */
async function modelBlob(onBytes: (n: number) => void): Promise<Blob> {
	const url = `${API_BASE}/api/keyboard/model?rev=${KANA_KANJI_MODEL.revision}`;
	const cache = await caches.open(MODEL_CACHE).catch(() => null);
	const hit = await cache?.match(url);
	if (hit) {
		const blob = await hit.blob();
		onBytes(blob.size);
		return blob;
	}
	const res = await download(url, "model");
	const blob = await readBody(res, onBytes).catch((err) => {
		throw err instanceof DownloadError ? err : new DownloadError(`model: ${err}`);
	});
	// A body cut short without an error is a download that failed, not a model to keep.
	const expected = Number(res.headers.get("Content-Length")) || 0;
	if (expected && blob.size !== expected) throw new DownloadError(`model: ${blob.size} of ${expected} bytes`);
	if (cache) {
		// A model pinned by an earlier version is 21MB nothing will read again.
		for (const old of await cache.keys().catch(() => [] as readonly Request[])) {
			if (old.url !== new URL(url, window.location.href).href) await cache.delete(old).catch(() => {});
		}
		await cache.put(url, new Response(blob)).catch(() => {});
	}
	return blob;
}

/** A model that would not load or answered wrongly is not read from the cache again. */
async function forgetModel(): Promise<void> {
	await caches.delete(MODEL_CACHE).catch(() => {});
}

async function browserEngine(progress: (p: LoadProgress) => void): Promise<Complete> {
	const wasm = await download(`${API_BASE}/api/keyboard/engine.wasm`, "engine");
	const total = (Number(wasm.headers.get("Content-Length")) || 0) + KANA_KANJI_MODEL.bytes;
	let loaded = 0;
	const onBytes = (n: number) => {
		loaded += n;
		progress({ phase: "download", loaded: Math.min(loaded, total), total });
	};
	progress({ phase: "download", loaded, total });
	const wasmUrl = URL.createObjectURL(
		await readBody(wasm, onBytes).catch((err) => {
			throw err instanceof DownloadError ? err : new DownloadError(`engine: ${err}`);
		}),
	);
	const { Wllama } = await import("@wllama/wllama");
	const wllama = new Wllama(
		{ default: wasmUrl },
		{
			suppressNativeLog: true,
			logger: { debug: () => {}, log: () => {}, warn: console.warn, error: console.error },
		},
	);
	// One thread: several need the page cross-origin isolated, which would
	// shut out the spaces and a peer's images, and one already converts a
	// sentence in about 100ms on a phone. No WebGPU: on a phone it answered
	// wrongly without an error.
	const model = await modelBlob(onBytes);
	progress({ phase: "start" });
	await wllama.loadModel([model], { ...KANA_KANJI_LOAD });
	return async ({ prompt, maxTokens, logprobs }): Promise<CompletionResult> => {
		const res = await wllama.createCompletion({
			prompt,
			max_tokens: maxTokens,
			temperature: 0,
			stop: stopStrings(),
			...(logprobs ? { logprobs } : {}),
		});
		const choice = res.choices[0];
		const steps = (
			choice.logprobs as unknown as { content?: CompletionResult["steps"] } | null
		)?.content;
		return { text: choice.text, steps };
	};
}

async function serverConvert(reading: string, before: string, more: boolean): Promise<string[]> {
	// The server converts nothing longer either, and refuses a request past its limits.
	if ([...reading].length > MAX_READING) return [];
	const res = await authFetch(`${API_BASE}/api/keyboard/convert`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		// Only the end of the text before the caret goes into the prompt.
		body: JSON.stringify({ reading, before: [...before].slice(-CONTEXT_CHARS).join(""), more }),
	});
	if (!res.ok) throw new Error(`convert: ${res.status}`);
	return ((await res.json()) as { candidates: string[] }).candidates;
}

interface Job {
	reading: string;
	before: string;
	more: boolean;
	resolve: (found: string[]) => void;
	reject: (err: unknown) => void;
}

export interface EngineSources {
	/** The page's own engine, reporting how far it has got. */
	browser: (progress: (p: LoadProgress) => void) => Promise<Complete>;
	server: (reading: string, before: string, more: boolean) => Promise<string[]>;
	graceMs: number;
	/** Skip the page's engine. */
	serverOnly: () => boolean;
	/** After the server failed, how long until it is asked again. */
	serverRetryMs?: number;
	/** After the page's engine failed to download, how long until it is tried again; doubled each time. */
	browserRetryMs?: number;
	/** Drops what the page's engine kept, after it would not start or answered wrongly. */
	forget?: () => Promise<void>;
}

/** A server that failed is asked again this soon: on a phone it is usually the connection, back in seconds. */
const SERVER_RETRY_MS = 5_000;

/**
 * The page's one converter. A request made while another runs replaces any
 * still waiting, since the keyboard only wants candidates for the reading as
 * it now stands; the replaced one answers empty.
 *
 * Two engines, each tracked on its own. The page's is loaded once at a time
 * and preferred once it has passed its self-test. The server converts in the
 * meantime: never waited on past the grace, or at all once a reading is
 * waiting, and asked again a few seconds after it fails rather than written
 * off, since what failed it is usually the same connection that stalled the
 * page's download.
 */
export class KanaKanji implements Converter {
	state: EngineState = "idle";
	/** The page's engine while it loads, also when the server converts meanwhile. */
	progress: LoadProgress | null = null;
	private readonly listeners = new Set<() => void>();
	private complete: Complete | null = null;
	private browserLoad: Promise<Complete | null> | null = null;
	private browserFailedAt = 0;
	private browserFailures = 0;
	/** The page's engine would not start or answered wrongly: not tried again on this page. */
	private browserBroken = false;
	private serverOk = false;
	private serverCheck: Promise<boolean> | null = null;
	private serverFailedAt = 0;
	private started: Promise<void> | null = null;
	private graceOver = false;
	private endGrace: () => void = () => {};
	private running = false;
	private waiting: Job | null = null;

	constructor(private readonly sources: EngineSources) {}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private notify() {
		for (const l of this.listeners) l();
	}

	/** The state follows from the two engines; nothing sets it directly. */
	private update() {
		let next: EngineState;
		if (this.complete) next = "browser";
		else if (this.serverOk && (this.graceOver || !this.browserLoad)) next = "server";
		else if (this.browserLoad || this.serverCheck) next = "loading";
		else next = this.started ? "none" : "idle";
		if (next === this.state) return;
		this.state = next;
		this.notify();
	}

	/**
	 * Starts loading the page's engine and resolves once there is a first
	 * answer: the page's engine within the grace, or else the server's check.
	 */
	start(): Promise<void> {
		this.loadBrowser();
		if (!this.started) {
			const grace = new Promise<void>((resolve) => {
				const timer = setTimeout(() => this.endGrace(), this.sources.graceMs);
				this.endGrace = () => {
					clearTimeout(timer);
					if (this.graceOver) return;
					this.graceOver = true;
					resolve();
					this.update();
				};
			});
			const browser = this.browserLoad;
			this.started = (async () => {
				const loaded = await Promise.race([browser ?? Promise.resolve(null), grace.then(() => null)]);
				if (!loaded) await this.checkServer();
			})();
			this.update();
		}
		return this.started;
	}

	/** One load at a time, and another only a while after one failed. */
	private loadBrowser() {
		if (this.complete || this.browserLoad || this.browserBroken || this.sources.serverOnly()) return;
		const retryMs = (this.sources.browserRetryMs ?? RETRY_AFTER_MS) * 2 ** Math.max(0, this.browserFailures - 1);
		if (this.browserFailures && Date.now() - this.browserFailedAt < retryMs) return;
		this.browserLoad = this.tryBrowser().then((complete) => {
			this.browserLoad = null;
			if (complete) this.complete = complete;
			else {
				this.browserFailedAt = Date.now();
				this.browserFailures++;
			}
			this.update();
			return complete;
		});
	}

	/** Whether the server converts; asked again once it has been down a while. */
	private checkServer(): Promise<boolean> {
		if (this.serverOk) return Promise.resolve(true);
		if (this.serverCheck) return this.serverCheck;
		const retryMs = this.sources.serverRetryMs ?? SERVER_RETRY_MS;
		if (this.serverFailedAt && Date.now() - this.serverFailedAt < retryMs) return Promise.resolve(false);
		this.serverCheck = this.serverPasses().then((ok) => {
			this.serverCheck = null;
			this.serverOk = ok;
			if (ok) console.log("keyboard: conversion on the server");
			else this.serverFailedAt = Date.now();
			this.update();
			return ok;
		});
		this.update();
		return this.serverCheck;
	}

	/** The page's engine, or null when it did not start or answered wrongly. Never rejects. */
	private async tryBrowser(): Promise<Complete | null> {
		const t0 = performance.now();
		try {
			const complete = await this.sources.browser((p) => {
				// A download arrives in hundreds of pieces; Settings shows whole percents.
				const was = this.progress;
				if (p.phase === "download" && was?.phase === "download" && percentOf(p) === percentOf(was)) return;
				this.progress = p;
				this.notify();
			});
			const loaded = performance.now();
			if (await passesSelfTest(complete)) {
				console.log(
					`keyboard: conversion in the browser (load ${Math.round(loaded - t0)}ms, self-test ${Math.round(performance.now() - loaded)}ms)`,
				);
				return complete;
			}
			console.warn("keyboard: the browser's conversion failed its self-test");
			await this.giveUpBrowser();
		} catch (err) {
			console.warn("keyboard: the browser's conversion did not start:", err);
			if (!(err instanceof DownloadError)) await this.giveUpBrowser();
		} finally {
			this.progress = null;
			this.notify();
		}
		return null;
	}

	private async giveUpBrowser() {
		this.browserBroken = true;
		await this.sources.forget?.().catch(() => {});
	}

	private async serverPasses(): Promise<boolean> {
		try {
			const [got] = await this.sources.server(SELF_TEST.reading, "", false);
			if (got === SELF_TEST.expect) return true;
			console.warn("keyboard: the server's conversion failed its self-test:", got);
		} catch (err) {
			console.warn("keyboard: no conversion on the server:", err);
		}
		return false;
	}

	private async inBrowser(complete: Complete, job: Job): Promise<string[]> {
		try {
			return await (job.more
				? moreCandidates(complete, job.reading, job.before)
				: convertReading(complete, job.reading, job.before));
		} catch (err) {
			console.warn("keyboard: the browser's conversion stopped working:", err);
			this.complete = null;
			this.browserBroken = true;
			this.update();
			return [];
		}
	}

	private async onServer(job: Job): Promise<string[]> {
		try {
			return await this.sources.server(job.reading, job.before, job.more);
		} catch (err) {
			console.warn("keyboard: the server's conversion failed:", err);
			this.serverOk = false;
			this.serverFailedAt = Date.now();
			this.update();
			return [];
		}
	}

	/**
	 * Whichever engine answers first: the page's when it is ready, else the
	 * server's, without waiting on a page engine that may never finish. With
	 * neither, the reading commits as kana.
	 */
	private async run(job: Job): Promise<string[]> {
		if (this.complete) return this.inBrowser(this.complete, job);
		const server = this.checkServer();
		const browser = this.browserLoad;
		if (browser) {
			const first = await Promise.race([
				browser.then((complete) => ({ complete, ok: false })),
				server.then((ok) => ({ complete: null, ok })),
			]);
			if (first.complete) return this.inBrowser(first.complete, job);
			if (first.ok) return this.onServer(job);
			// The page's engine failed first: the server's answer decides.
			return (await server) ? this.onServer(job) : [];
		}
		return (await server) ? this.onServer(job) : [];
	}

	private pump() {
		if (this.running || !this.waiting) return;
		const job = this.waiting;
		this.waiting = null;
		this.running = true;
		void this.start();
		this.endGrace();
		this.run(job)
			.then(job.resolve, job.reject)
			.finally(() => {
				this.running = false;
				this.pump();
			});
	}

	private enqueue(reading: string, before: string, more: boolean): Promise<string[]> {
		return new Promise((resolve, reject) => {
			this.waiting?.resolve([]);
			this.waiting = { reading, before, more, resolve, reject };
			this.pump();
		});
	}

	convert(reading: string, before: string): Promise<string[]> {
		return this.enqueue(reading, before, false);
	}

	more(reading: string, before: string): Promise<string[]> {
		return this.enqueue(reading, before, true);
	}
}

export const kanaKanji = new KanaKanji({
	browser: browserEngine,
	server: serverConvert,
	graceMs: BROWSER_GRACE_MS,
	forget: forgetModel,
	// `?kanaKanji=server` skips the page's engine, for checking the fallback on a device.
	serverOnly: () => new URLSearchParams(window.location.search).get("kanaKanji") === "server",
});

/**
 * The converter. It starts loading on the first reading it is asked to
 * convert, not when a keyboard is shown: every touch screen shows one, and a
 * device that only ever types letters never fetches the model. The server
 * answers while the page's engine loads, so the first word is not held up.
 */
export function useKanaKanji(): KanaKanji {
	return kanaKanji;
}

export function useEngineState(): EngineState {
	return useSyncExternalStore(kanaKanji.subscribe, () => kanaKanji.state);
}

export function useEngineProgress(): LoadProgress | null {
	return useSyncExternalStore(kanaKanji.subscribe, () => kanaKanji.progress);
}
