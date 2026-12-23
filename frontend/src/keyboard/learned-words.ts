import { useSyncExternalStore } from "react";
import {
	type LearnedChange,
	LearnedList,
	type LearnedWord,
	type LearnedWords,
	worthLearning,
} from "../../../shared/learned-words";
import { API_BASE, authFetch } from "../services/api";

/** How old the list may be when the keyboard next comes up: a word picked on another device is there soon after. */
const STALE_MS = 60_000;

const URL_BASE = `${API_BASE}/api/keyboard/learned`;

/**
 * The words picked on this keyboard and the person's others. Kept on the
 * server the page came from, also when the pane is a peer's: they are the
 * person's, not the machine's. A pick counts here at once and is sent behind.
 */
export class LearnedStore {
	readonly list = new LearnedList();
	private loadedAt = Number.NEGATIVE_INFINITY;
	/** One request at a time: a pick and its undo must arrive in that order, and a load must not miss a pick under way. */
	private queue: Promise<unknown> = Promise.resolve();
	private readonly listeners = new Set<() => void>();
	private snapshot: readonly LearnedWord[] = [];
	private unread = false;
	private waiting = 0;
	/** Counts changes made here, to tell an answer that has not heard of the latest. */
	private changes = 0;

	constructor(private readonly request: (path: string, init?: RequestInit) => Promise<Response>) {}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	words = (): readonly LearnedWord[] => this.snapshot;

	/** The server did not give its list, so nothing here says how many there are. */
	failed = (): boolean => this.unread;

	private changed(): void {
		this.snapshot = this.list.words;
		for (const l of this.listeners) l();
	}

	/** A change made by the person here, rather than one read from the server. */
	private changedHere(): void {
		this.changes++;
		this.changed();
	}

	private send(path: string, init?: RequestInit): Promise<Response> {
		this.waiting++;
		const sent = this.queue.then(async () => {
			const res = await this.request(path, init);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return res;
		});
		this.queue = sent.catch(() => {}).finally(() => {
			this.waiting--;
		});
		return sent;
	}

	async load(force = false): Promise<void> {
		if (this.waiting > 0 || (!force && performance.now() - this.loadedAt < STALE_MS)) return;
		this.loadedAt = performance.now();
		const { changes } = this;
		try {
			const body = (await (await this.send("")).json()) as Partial<LearnedWords>;
			this.unread = false;
			if (changes !== this.changes || !Array.isArray(body.words)) return;
			this.list.replace(body.words);
			this.changed();
		} catch (err) {
			this.loadedAt = Number.NEGATIVE_INFINITY;
			this.unread = true;
			this.changed();
			console.warn("keyboard: the learned words did not load:", String(err));
		}
	}

	private change(change: Omit<LearnedChange, "id">): string {
		const full = { ...change, id: changeId() };
		this.list.apply(full, Date.now());
		this.changedHere();
		this.send("/changes", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(full),
		}).catch((err) => console.warn("keyboard: a learned word was not kept:", String(err)));
		return full.id;
	}

	/** A word committed for `reading`; the id takes it back. */
	use(reading: string, word: string, chosen: boolean): string | null {
		return worthLearning(reading, word, chosen) ? this.change({ kind: "use", reading, word, chosen }) : null;
	}

	forget(reading: string, word: string): string {
		return this.change({ kind: "forget", reading, word, chosen: false });
	}

	/** Asked of the server also when this copy cannot tell: the list may have been read again since. */
	undo(id: string): void {
		const undone = this.list.undo(id);
		if (undone) this.changedHere();
		this.send(`/changes/${id}`, { method: "DELETE" })
			.then(async () => {
				if (!undone) await this.load(true);
			})
			.catch((err) => console.warn("keyboard: a learned word was not taken back:", String(err)));
	}

	/** Rejects when the server did not, and then nothing is forgotten here either. */
	async clear(): Promise<void> {
		await this.send("", { method: "DELETE" });
		this.unread = false;
		this.list.clear();
		this.changedHere();
	}
}

/** Not `randomUUID`, which a page that is not served securely does not have. */
function changeId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const learned = new LearnedStore((path, init) => authFetch(`${URL_BASE}${path}`, init));

export function useLearnedWords(): readonly LearnedWord[] {
	return useSyncExternalStore(learned.subscribe, learned.words);
}

export function useLearnedWordsFailed(): boolean {
	return useSyncExternalStore(learned.subscribe, learned.failed);
}
