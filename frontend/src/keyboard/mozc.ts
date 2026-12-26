import { API_BASE, authFetch } from "../services/api";
import { storageKey } from "../utils/app-storage";
import type { Clause } from "./clauses";
import { kanaKanji } from "./kana-kanji";
import { learned } from "./learned-words";
import type { Converter } from "./SoftKeyboard";

/** A clause as Mozc splits a reading, its likeliest writing first. */
export interface MozcSegment {
	reading: string;
	candidates: string[];
}

export type MozcCall = { id: number } & (
	| { type: "open"; script: ArrayBuffer; wasm: ArrayBuffer; data: ArrayBuffer }
	| { type: "convert"; reading: string; before: string }
	| { type: "learn"; clauses: readonly Clause[]; before: string }
);

export type MozcReply = { id: number; ok: true; result?: MozcSegment[] | boolean } | { id: number; ok: false; error: string };

export interface MozcEngine {
	convert(reading: string, before: string): Promise<MozcSegment[]>;
	learn(clauses: readonly Clause[], before: string): Promise<boolean>;
	close(): void;
}

const FILES = ["mozc_web.js", "mozc_web.wasm", "mozc.data"] as const;
const URL_BASE = `${API_BASE}/api/keyboard/mozc`;
/** 14MB, over a phone's line. */
const DOWNLOAD_MS = 300_000;
const CACHE = storageKey("keyboard-mozc");
/** How many of the words picked before are taught again as it opens, the latest ones. */
const MOST_TAUGHT = 500;
/** Whole sentences offered beside the first: the rest is for the clauses. */
const MOST_SENTENCES = 8;
/** One clause's own words are what is looked through. */
const MOST_WORDS = 20;
const REMEMBERED = 8;

/** Each file from this browser's own copy, or fetched and kept. Another build's copies go. */
async function files(): Promise<ArrayBuffer[]> {
	const cache = await caches.open(CACHE).catch(() => null);
	const kept = (await cache?.keys()) ?? [];
	const keptRev = kept[0] && new URL(kept[0].url).searchParams.get("rev");
	const rev = await authFetch(URL_BASE, { cache: "no-store" })
		.then((res) => (res.ok ? (res.json() as Promise<{ rev?: string }>) : null))
		.then((body) => body?.rev)
		.catch(() => undefined)
		// Not reached now, but it was before.
		.then((found) => found || keptRev);
	if (!rev) throw new Error("no converter on this server");
	const got = await Promise.all(
		FILES.map(async (name) => {
			const url = `${URL_BASE}/${name}?rev=${rev}`;
			let res = await cache?.match(url);
			if (!res) {
				res = await authFetch(url, { cache: "no-store", priority: "low" }, DOWNLOAD_MS);
				if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
				// Not kept where there is no room: then it is fetched again the next time.
				await cache?.put(url, res.clone()).catch(() => {});
			}
			const body = res.body as ReadableStream<Uint8Array<ArrayBuffer>>;
			return new Response(body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
		}),
	);
	for (const request of kept) if (!request.url.endsWith(`?rev=${rev}`)) await cache?.delete(request);
	return got;
}

async function openInWorker(): Promise<MozcEngine> {
	const [script, wasm, data] = await files();
	const worker = new Worker(new URL("./mozc-worker.ts", import.meta.url), { type: "module" });
	const waiting = new Map<number, (reply: MozcReply) => void>();
	let last = 0;
	const failAll = (error: string) => {
		for (const [id, resolve] of waiting) resolve({ id, ok: false, error });
		waiting.clear();
	};
	worker.onmessage = ({ data: reply }: MessageEvent<MozcReply>) => {
		waiting.get(reply.id)?.(reply);
		waiting.delete(reply.id);
	};
	worker.onerror = (e) => failAll(e.message || "the worker failed");
	const call = async (build: (id: number) => MozcCall, transfer: Transferable[] = []) => {
		const id = ++last;
		const reply = await new Promise<MozcReply>((resolve) => {
			waiting.set(id, resolve);
			worker.postMessage(build(id), transfer);
		});
		if (!reply.ok) throw new Error(reply.error);
		return reply.result;
	};
	const close = () => {
		worker.terminate();
		failAll("closed");
	};
	try {
		await call((id) => ({ id, type: "open", script, wasm, data }), [script, wasm, data]);
	} catch (err) {
		close();
		throw err;
	}
	return {
		convert: async (reading, before) => (await call((id) => ({ id, type: "convert", reading, before }))) as MozcSegment[],
		learn: async (clauses, before) => (await call((id) => ({ id, type: "learn", clauses, before }))) === true,
		close,
	};
}

const written = (clauses: readonly Clause[]) => clauses.map((c) => c.text).join("");

/**
 * The first sentence and those with one clause written another way, the
 * likelier ones first; for a single clause, its words.
 */
export function sentencesOf(segments: readonly MozcSegment[]): Clause[][] {
	const best = segments.map(({ reading, candidates }) => ({ reading, text: candidates[0] ?? reading, writings: candidates }));
	if (best.length === 1) return best[0].writings.slice(0, MOST_WORDS).map((text) => [{ ...best[0], text }]);
	const sentences: Clause[][] = [best];
	for (let rank = 1; rank < MOST_SENTENCES; rank++) {
		for (let i = 0; i < best.length && sentences.length < MOST_SENTENCES; i++) {
			const text = segments[i].candidates[rank];
			if (text) sentences.push(best.map((clause, k) => (k === i ? { ...clause, text } : clause)));
		}
	}
	return sentences;
}

/**
 * Conversion by Mozc in this page. Until it has opened, or where it does not,
 * the other converter answers.
 */
export class MozcConverter implements Converter {
	private engine: MozcEngine | null = null;
	private opening: Promise<void> | null = null;
	/** The clauses of the sentences given last, by reading. */
	private readonly given = new Map<string, Clause[][]>();

	constructor(
		private readonly openEngine: () => Promise<MozcEngine>,
		private readonly meanwhile: Converter,
		private readonly known: () => Promise<readonly Clause[]>,
	) {}

	/** Once: one that did not open is tried again on the next page. */
	open(): Promise<void> {
		this.opening ??= (async () => {
			const t0 = performance.now();
			try {
				const engine = await this.openEngine();
				const opened = performance.now();
				let taught = 0;
				for (const word of await this.known()) if (await engine.learn([word], "")) taught++;
				this.engine = engine;
				console.log(`keyboard: Mozc in the browser (load ${Math.round(opened - t0)}ms, ${taught} words in ${Math.round(performance.now() - opened)}ms)`);
			} catch (err) {
				console.warn("keyboard: Mozc did not open:", err);
			}
		})();
		return this.opening;
	}

	/** Opens it anew, without what has been forgotten since. */
	reopen(): void {
		if (!this.opening) return;
		const before = this.opening;
		this.opening = null;
		void before.then(() => {
			this.engine?.close();
			this.engine = null;
			void this.open();
		});
	}

	private async sentences(reading: string, before: string): Promise<Clause[][] | null> {
		if (!this.engine) return null;
		try {
			const segments = await this.engine.convert(reading, before);
			if (segments.length === 0) return null;
			const sentences = sentencesOf(segments);
			this.given.delete(reading);
			this.given.set(reading, sentences);
			for (const old of this.given.keys()) {
				if (this.given.size <= REMEMBERED) break;
				this.given.delete(old);
			}
			return sentences;
		} catch (err) {
			console.warn("keyboard: Mozc stopped working:", err);
			this.engine = null;
			return null;
		}
	}

	async convert(reading: string, before: string): Promise<string[]> {
		void this.open();
		const sentences = await this.sentences(reading, before);
		return sentences ? [written(sentences[0])] : this.meanwhile.convert(reading, before);
	}

	async more(reading: string, before: string): Promise<string[]> {
		const sentences = await this.sentences(reading, before);
		return sentences ? sentences.map(written) : (this.meanwhile.more?.(reading, before) ?? []);
	}

	clauses(reading: string, text: string): Clause[] | undefined {
		return this.given.get(reading)?.find((sentence) => written(sentence) === text);
	}

	learn(clauses: readonly Clause[], before: string): void {
		this.engine?.learn(clauses, before).catch((err) => console.warn("keyboard: Mozc did not learn:", String(err)));
	}
}

export const mozc = new MozcConverter(openInWorker, kanaKanji, async () => {
	await learned.load();
	// The latest last, since what is learned later goes before.
	return learned.list.words
		.filter((w) => w.picks > 0)
		.slice(0, MOST_TAUGHT)
		.reverse()
		.map(({ reading, word }) => ({ reading, text: word }));
});
