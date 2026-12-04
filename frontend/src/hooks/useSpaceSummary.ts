import { useEffect, useState } from "react";
import type { SpaceSummary, SpacesResponse } from "../../../shared/types";
import { API_BASE, authFetch } from "../services/api";

/**
 * One fetch of the spaces list shared by every card in the chat: a transcript
 * can link the same space many times, and each link asking on its own would be
 * a request per message on every load.
 */
const FRESH_MS = 15_000;
let cached: { at: number; list: Promise<SpaceSummary[]> } | null = null;

function loadSpaces(): Promise<SpaceSummary[]> {
	if (!cached || Date.now() - cached.at > FRESH_MS) {
		cached = {
			at: Date.now(),
			list: authFetch(`${API_BASE}/api/main/spaces`)
				.then((res) => (res.ok ? (res.json() as Promise<SpacesResponse>) : { spaces: [], hidden: [] }))
				.then((data) => [...data.spaces, ...data.hidden])
				.catch(() => []),
		};
	}
	return cached.list;
}

/** `undefined` while loading, `null` when there is no such space. */
export function useSpaceSummary(name: string): SpaceSummary | null | undefined {
	const [space, setSpace] = useState<SpaceSummary | null | undefined>(undefined);
	useEffect(() => {
		let live = true;
		void loadSpaces().then((list) => {
			if (live) setSpace(list.find((s) => s.name === name) ?? null);
		});
		return () => {
			live = false;
		};
	}, [name]);
	return space;
}
