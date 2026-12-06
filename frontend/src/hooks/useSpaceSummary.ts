import { useEffect, useState } from "react";
import type { SpaceSummary, SpacesResponse } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";
import { remotePeerId, spacesApiPath } from "../utils/spaces";

/**
 * One fetch of the spaces list shared by every card in the chat: a transcript
 * can link the same space many times, and each link asking on its own would be
 * a request per message on every load.
 */
const FRESH_MS = 15_000;
/** Per server: a peer's main has spaces of its own, with the same names. */
const cache = new Map<string, { at: number; list: Promise<SpaceSummary[]> }>();

function loadSpaces(peerId: string | undefined): Promise<SpaceSummary[]> {
	const key = peerId ?? "";
	let cached = cache.get(key);
	if (!cached || Date.now() - cached.at > FRESH_MS) {
		cached = {
			at: Date.now(),
			list: authFetch(`${API_BASE}${spacesApiPath(peerId)}`)
				.then((res) => (res.ok ? (res.json() as Promise<SpacesResponse>) : { spaces: [], hidden: [] }))
				.then((data) => [...data.spaces, ...data.hidden])
				.catch(() => []),
		};
		cache.set(key, cached);
	}
	return cached.list;
}

/** `undefined` while loading, `null` when there is no such space. */
export function useSpaceSummary(name: string, peerId?: string): SpaceSummary | null | undefined {
	const [space, setSpace] = useState<SpaceSummary | null | undefined>(undefined);
	const peer = remotePeerId(peerId);
	useEffect(() => {
		let live = true;
		void loadSpaces(peer).then((list) => {
			if (live) setSpace(list.find((s) => s.name === name) ?? null);
		});
		return () => {
			live = false;
		};
	}, [name, peer]);
	return space;
}
