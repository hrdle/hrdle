import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { LocalSttStatus, SttModel, SttProvider } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";

export interface SttEndpoint {
	/** The first in the order, set up or not. */
	provider: SttProvider;
	/** Every transcriber in the order an utterance tries them, set up or not. */
	order: SttProvider[];
	/** What is set up to be chosen. */
	providers: SttProvider[];
	url: string | null;
	model: string | null;
	/** Whether a failed utterance goes on to a stand-in. */
	fallback: boolean;
	/** Who hears an utterance, in order, by label. Empty when nothing is set up. */
	route: string[];
	/** Haas is first with the fallback off and its files have gone: speech fails rather than leaves. */
	localGone?: boolean;
}

export interface SttSettings {
	sttEndpoint: SttEndpoint;
	hasApiKey: boolean;
	hasEndpointKey: boolean;
	sttModel: SttModel;
	sttBias: boolean;
	sttBiasSource: "setting" | "env" | "default";
}

export interface SttState {
	settings: SttSettings;
	local: LocalSttStatus;
}

export const LOCAL_STT_URL = `${API_BASE}/api/glasses/local-stt`;
const SETTINGS_URL = `${API_BASE}/api/glasses/settings`;

export async function sttRequest<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await authFetch(url, init);
	if (!res.ok) throw new Error(String(res.status));
	return res.json();
}

/**
 * One copy for Settings: the phone's list says "Groq → Haas" from the same
 * read the Voice page draws, so the two never disagree after a change.
 */
let current: SttState | null = null;
let unreadable = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: SttState | null, failed: boolean): void {
	current = next ?? current;
	unreadable = failed && !current;
	for (const listener of listeners) listener();
}

export function reloadSttSettings(): Promise<void> {
	loading ??= Promise.all([
		sttRequest<SttSettings>(SETTINGS_URL),
		sttRequest<LocalSttStatus>(LOCAL_STT_URL),
	])
		.then(([settings, local]) => {
			// A server from before the destinations existed answers without them.
			if (!settings?.sttEndpoint || !local) throw new Error("unexpected speech settings");
			set({ settings, local }, false);
		})
		.catch((err) => {
			set(null, true);
			throw err;
		})
		.finally(() => {
			loading = null;
		});
	return loading;
}

export async function putSttSettings(patch: Record<string, unknown>): Promise<void> {
	await sttRequest(SETTINGS_URL, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(patch),
	});
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useSttSettings(): {
	state: SttState | null;
	/** Nothing could be read, so a page would wait forever. */
	unreadable: boolean;
	reload: () => Promise<void>;
} {
	const state = useSyncExternalStore(subscribe, () => current);
	const failed = useSyncExternalStore(subscribe, () => unreadable);
	useEffect(() => {
		reloadSttSettings().catch(() => {});
	}, []);
	const reload = useCallback(() => reloadSttSettings().catch(() => {}), []);
	return { state, unreadable: failed, reload };
}

/**
 * Which of the transcribers in `endpoint.order` an utterance reaches, as the
 * server decides it (`stt-provider.ts`): those set up, in order - all of them
 * with the fallback on, the first alone with it off. Haas whose files have
 * gone stays the one with the fallback off, so that speech meant to stay here
 * fails rather than leaves.
 */
export function sttTried(endpoint: SttEndpoint, hasGroqKey: boolean): SttProvider[] {
	if (endpoint.localGone) return ["local"];
	const setUp = (p: SttProvider) =>
		p === "groq" ? hasGroqKey : p === "custom" ? !!endpoint.url : endpoint.providers.includes(p);
	const ready = endpoint.order.filter(setUp);
	return endpoint.fallback ? ready : ready.slice(0, 1);
}

/** `order` with `p` moved one place towards the front (-1) or the back (1). */
export function moveInOrder(order: SttProvider[], p: SttProvider, step: -1 | 1): SttProvider[] {
	const from = order.indexOf(p);
	const to = from + step;
	if (from < 0 || to < 0 || to >= order.length) return order;
	const next = [...order];
	[next[from], next[to]] = [next[to], next[from]];
	return next;
}
