import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { LocalSttStatus, SttModel, SttProvider } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";

export interface SttEndpoint {
	/** The destination chosen first. */
	provider: SttProvider;
	/** What is set up to be chosen. */
	providers: SttProvider[];
	url: string | null;
	model: string | null;
	/** Whether a failed utterance goes on to a stand-in. */
	fallback: boolean;
	/** Who hears an utterance, in order, by label. Empty when nothing is set up. */
	route: string[];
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
 * The destinations in the order an utterance tries them, as the server orders
 * them (`stt-provider.ts`): the chosen one, then Haas, a custom server and
 * Groq, with what is not set up after them. `tried` is the ones an utterance
 * actually reaches: only the first when stand-ins are off or the first keeps
 * speech on this machine, and never Groq without a key.
 */
export function sttOrder(
	endpoint: SttEndpoint,
	hasGroqKey: boolean,
): { order: SttProvider[]; tried: SttProvider[] } {
	// `provider` is the stored choice; a custom server chosen before its URL
	// was typed sends to Groq, so that is what leads here.
	const first = endpoint.provider === "custom" && !endpoint.url ? "groq" : endpoint.provider;
	// `providers` always names Groq and a custom server; the server counts a
	// custom server as a stand-in only once it has a URL.
	const setUp = (p: SttProvider) =>
		p === "groq" || (p === "custom" ? !!endpoint.url : endpoint.providers.includes(p));
	const standIns = (["local", "custom", "groq"] as const).filter((p) => p !== first && setUp(p));
	const rest = (["groq", "local", "custom"] as const).filter((p) => p !== first && !standIns.includes(p));
	const reached = endpoint.fallback && first !== "local" ? [first, ...standIns] : [first];
	return {
		order: [first, ...standIns, ...rest],
		tried: reached.filter((p) => p !== "groq" || hasGroqKey),
	};
}
