import { useEffect, useSyncExternalStore } from "react";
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

/** The body, reporting each piece as it arrives. */
async function readBody(res: Response, onBytes: (n: number) => void): Promise<Blob> {
	if (!res.body) {
		const blob = await res.blob();
		onBytes(blob.size);
		return blob;
	}
	const reader = res.body.getReader();
	const parts: Uint8Array[] = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		parts.push(value);
		onBytes(value.byteLength);
	}
	return new Blob(parts as BlobPart[]);
}

/** After conversion was found unavailable, the next keyboard shown tries again once this has passed. */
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
	const res = await authFetch(url);
	if (!res.ok) throw new Error(`model: ${res.status}`);
	const blob = await readBody(res, onBytes);
	if (cache) {
		// A model pinned by an earlier version is 21MB nothing will read again.
		for (const old of await cache.keys().catch(() => [] as readonly Request[])) {
			if (old.url !== new URL(url, window.location.href).href) await cache.delete(old).catch(() => {});
		}
		await cache.put(url, new Response(blob)).catch(() => {});
	}
	return blob;
}

async function browserEngine(progress: (p: LoadProgress) => void): Promise<Complete> {
	const wasm = await authFetch(`${API_BASE}/api/keyboard/engine.wasm`);
	if (!wasm.ok) throw new Error(`engine: ${wasm.status}`);
	const total = (Number(wasm.headers.get("Content-Length")) || 0) + KANA_KANJI_MODEL.bytes;
	let loaded = 0;
	const onBytes = (n: number) => {
		loaded += n;
		progress({ phase: "download", loaded: Math.min(loaded, total), total });
	};
	progress({ phase: "download", loaded, total });
	const wasmUrl = URL.createObjectURL(await readBody(wasm, onBytes));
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
}

/**
 * The page's one converter. A request made while another runs replaces any
 * still waiting, since the keyboard only wants candidates for the reading as
 * it now stands; the replaced one answers empty.
 *
 * The page's engine is preferred, but never waited on for longer than the
 * grace, or at all once a reading needs converting: the server converts
 * until the page's engine is ready, and the page's takes over when it is.
 */
export class KanaKanji implements Converter {
	state: EngineState = "idle";
	/** The page's engine while it loads, also when the server converts meanwhile. */
	progress: LoadProgress | null = null;
	private readonly listeners = new Set<() => void>();
	private complete: Complete | null = null;
	private started: Promise<void> | null = null;
	/** When conversion was last found unavailable. */
	private failedAt = 0;
	private running = false;
	private waiting: Job | null = null;
	/** Ends the wait for the page's engine early, when a reading is waiting to be converted. */
	private hurry: (() => void) | null = null;

	constructor(private readonly sources: EngineSources) {}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private notify() {
		for (const l of this.listeners) l();
	}

	private set(state: EngineState) {
		this.state = state;
		this.notify();
	}

	start(): Promise<void> {
		if (this.state === "none" && Date.now() - this.failedAt > RETRY_AFTER_MS) this.started = null;
		this.started ??= this.choose();
		return this.started;
	}

	/** The engine in use stopped answering: kana until the next attempt to start one. */
	private fail(err: unknown): never {
		console.warn("keyboard: conversion stopped working:", err);
		this.complete = null;
		this.failedAt = Date.now();
		this.set("none");
		throw err;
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
		} catch (err) {
			console.warn("keyboard: the browser's conversion did not start:", err);
		} finally {
			this.progress = null;
			this.notify();
		}
		return null;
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

	private useBrowser(complete: Complete) {
		this.complete = complete;
		this.set("browser");
	}

	private unavailable() {
		this.failedAt = Date.now();
		this.set("none");
	}

	private async choose(): Promise<void> {
		this.set("loading");
		if (this.sources.serverOnly()) {
			if (await this.serverPasses()) {
				console.log("keyboard: conversion on the server");
				this.set("server");
			} else this.unavailable();
			return;
		}
		const browser = this.tryBrowser();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<"late">((resolve) => {
			this.hurry = () => resolve("late");
			timer = setTimeout(() => resolve("late"), this.sources.graceMs);
			// Started by a reading to convert (pump), not by a keyboard being shown.
			if (this.running || this.waiting) resolve("late");
		});
		const first = await Promise.race([browser, late]);
		clearTimeout(timer);
		this.hurry = null;
		if (first !== "late") {
			if (first) this.useBrowser(first);
			else if (await this.serverPasses()) {
				console.log("keyboard: conversion on the server");
				this.set("server");
			} else this.unavailable();
			return;
		}

		console.log("keyboard: the browser's conversion is still loading; converting on the server meanwhile");
		const server = await this.serverPasses();
		if (server && this.state === "loading") this.set("server");
		void browser.then((complete) => {
			// The server's engine may have failed since; the page's still replaces it.
			if (complete) this.useBrowser(complete);
			else if (!server && this.state === "loading") this.unavailable();
		});
	}

	private async run(job: Job): Promise<string[]> {
		try {
			if (this.state === "browser" && this.complete) {
				return await (job.more
					? moreCandidates(this.complete, job.reading, job.before)
					: convertReading(this.complete, job.reading, job.before));
			}
			if (this.state === "server") return await this.sources.server(job.reading, job.before, job.more);
		} catch (err) {
			this.fail(err);
		}
		return [];
	}

	private pump() {
		if (this.running || !this.waiting) return;
		this.hurry?.();
		const job = this.waiting;
		this.waiting = null;
		this.running = true;
		this.start()
			.then(() => this.run(job))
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
	// `?kanaKanji=server` skips the page's engine, for checking the fallback on a device.
	serverOnly: () => new URLSearchParams(window.location.search).get("kanaKanji") === "server",
});

/** The converter, started the first time a keyboard that uses it is shown. */
export function useKanaKanji(): KanaKanji {
	useEffect(() => {
		void kanaKanji.start();
	}, []);
	return kanaKanji;
}

export function useEngineState(): EngineState {
	return useSyncExternalStore(kanaKanji.subscribe, () => kanaKanji.state);
}

export function useEngineProgress(): LoadProgress | null {
	return useSyncExternalStore(kanaKanji.subscribe, () => kanaKanji.progress);
}
