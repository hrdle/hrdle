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

const MODEL_CACHE = storageKey("keyboard-model");

/** After conversion was found unavailable, the next keyboard shown tries again once this has passed. */
const RETRY_AFTER_MS = 60_000;

/** The model, from this browser's cache when it has been fetched before. */
async function modelBlob(): Promise<Blob> {
	const url = `${API_BASE}/api/keyboard/model?rev=${KANA_KANJI_MODEL.revision}`;
	const cache = await caches.open(MODEL_CACHE).catch(() => null);
	const hit = await cache?.match(url);
	if (hit) return hit.blob();
	const res = await authFetch(url);
	if (!res.ok) throw new Error(`model: ${res.status}`);
	const blob = await res.blob();
	if (cache) {
		// A model pinned by an earlier version is 21MB nothing will read again.
		for (const old of await cache.keys().catch(() => [] as readonly Request[])) {
			if (old.url !== new URL(url, window.location.href).href) await cache.delete(old).catch(() => {});
		}
		await cache.put(url, new Response(blob)).catch(() => {});
	}
	return blob;
}

async function browserEngine(): Promise<Complete> {
	const wasm = await authFetch(`${API_BASE}/api/keyboard/engine.wasm`);
	if (!wasm.ok) throw new Error(`engine: ${wasm.status}`);
	const wasmUrl = URL.createObjectURL(await wasm.blob());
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
	await wllama.loadModel([await modelBlob()], { ...KANA_KANJI_LOAD });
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

/**
 * The page's one converter. A request made while another runs replaces any
 * still waiting, since the keyboard only wants candidates for the reading as
 * it now stands; the replaced one answers empty.
 */
class KanaKanji implements Converter {
	state: EngineState = "idle";
	private readonly listeners = new Set<() => void>();
	private complete: Complete | null = null;
	private started: Promise<void> | null = null;
	/** When conversion was last found unavailable. */
	private failedAt = 0;
	private running = false;
	private waiting: Job | null = null;

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private set(state: EngineState) {
		this.state = state;
		for (const l of this.listeners) l();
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

	private async tryBrowser(): Promise<boolean> {
		const t0 = performance.now();
		try {
			const complete = await browserEngine();
			const loaded = performance.now();
			if (await passesSelfTest(complete)) {
				this.complete = complete;
				console.log(
					`keyboard: conversion in the browser (load ${Math.round(loaded - t0)}ms, self-test ${Math.round(performance.now() - loaded)}ms)`,
				);
				return true;
			}
			console.warn("keyboard: the browser's conversion failed its self-test");
		} catch (err) {
			console.warn("keyboard: the browser's conversion did not start:", err);
		}
		return false;
	}

	private async choose(): Promise<void> {
		this.set("loading");
		// `?kanaKanji=server` skips the page's engine, for checking the fallback on a device.
		const serverOnly = new URLSearchParams(window.location.search).get("kanaKanji") === "server";
		if (!serverOnly && (await this.tryBrowser())) {
			this.set("browser");
			return;
		}
		try {
			const [got] = await serverConvert(SELF_TEST.reading, "", false);
			if (got === SELF_TEST.expect) {
				console.log("keyboard: conversion on the server");
				this.set("server");
				return;
			}
			console.warn("keyboard: the server's conversion failed its self-test:", got);
		} catch (err) {
			console.warn("keyboard: no conversion on the server either:", err);
		}
		this.failedAt = Date.now();
		this.set("none");
	}

	private async run(job: Job): Promise<string[]> {
		try {
			if (this.state === "browser" && this.complete) {
				return await (job.more
					? moreCandidates(this.complete, job.reading, job.before)
					: convertReading(this.complete, job.reading, job.before));
			}
			if (this.state === "server") return await serverConvert(job.reading, job.before, job.more);
		} catch (err) {
			this.fail(err);
		}
		return [];
	}

	private pump() {
		if (this.running || !this.waiting) return;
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

export const kanaKanji = new KanaKanji();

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
