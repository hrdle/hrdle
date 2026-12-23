import { AGENT_PROVIDER_IDS, DEFAULT_AGENT_PROVIDER, LOCAL_PEER_ID, PLAIN_SHELL, type SessionLaunch } from "../../../shared/types";
import { storageKey } from "./app-storage";
import { toHomeShortPath } from "./path";

/** A folder offered for a new session, and why it is on the list. */
export interface Place {
	path: string;
	kind: "recent" | "open" | "bookmark" | "sibling";
	/** The open session there, on any row. */
	session?: string;
	/** ISO time of the last conversation there, for a recent row. */
	at?: string;
}

export interface PlaceSources {
	/** Folders with a conversation on this machine. */
	projects: { projectPath: string; latestModified?: string }[];
	/** This machine's open sessions. */
	sessions: { name: string; path?: string }[];
	bookmarks: string[];
}

export const RECENT_MAX = 5;

export function baseName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1) || path;
}

export function parentOf(path: string): string | null {
	const at = path.lastIndexOf("/");
	return at > 0 ? path.slice(0, at) : null;
}

/**
 * The rows a new session opens on: where conversations were held lately, then
 * the open sessions' folders not already among those, then bookmarks. A folder
 * is listed once, under the first heading that has it.
 */
export function buildPlaces({ projects, sessions, bookmarks }: PlaceSources): Place[] {
	const sessionAt = new Map<string, string>();
	for (const s of sessions) if (s.path && !sessionAt.has(s.path)) sessionAt.set(s.path, s.name);
	const seen = new Set<string>();
	const out: Place[] = [];
	const add = (place: Place) => {
		if (seen.has(place.path)) return;
		seen.add(place.path);
		out.push({ ...place, session: sessionAt.get(place.path) });
	};
	const recent = projects
		.filter((p) => p.projectPath.startsWith("/") && p.latestModified)
		.sort((a, b) => (b.latestModified ?? "").localeCompare(a.latestModified ?? ""))
		.slice(0, RECENT_MAX);
	for (const p of recent) add({ path: p.projectPath, kind: "recent", at: p.latestModified });
	for (const path of sessionAt.keys()) add({ path, kind: "open" });
	for (const path of bookmarks) add({ path, kind: "bookmark" });
	return out;
}

export const SEARCH_PARENTS_MAX = 6;

/** The folders whose children a filter also looks through: home, and where the listed places sit. */
export function searchParents(places: Place[], home: string | null): string[] {
	const out: string[] = [];
	const add = (path: string | null) => {
		if (path && !out.includes(path) && (!home || path === home || path.startsWith(`${home}/`))) out.push(path);
	};
	add(home);
	for (const p of places) add(parentOf(p.path));
	return out.slice(0, SEARCH_PARENTS_MAX);
}

/** Whether the field holds a path rather than words to filter by. */
export function isPathQuery(query: string): boolean {
	return query.startsWith("~") || query.startsWith("/");
}

function matches(path: string, words: string): boolean {
	return toHomeShortPath(path).toLowerCase().includes(words);
}

/**
 * The places a filter keeps, then the folders beside them that it finds:
 * `children` holds what each of `searchParents` contains.
 */
export function filterPlaces(places: Place[], children: Map<string, string[]>, query: string): Place[] {
	const words = query.trim().toLowerCase();
	if (!words) return places;
	const kept = places.filter((p) => matches(p.path, words) || p.session?.toLowerCase().includes(words));
	const seen = new Set(places.map((p) => p.path));
	for (const paths of children.values()) {
		for (const path of paths) {
			if (seen.has(path) || !baseName(path).toLowerCase().includes(words)) continue;
			seen.add(path);
			kept.push({ path, kind: "sibling" });
		}
	}
	return kept;
}

/** The folder name a new session takes, told apart from the sessions already there. */
export function autoName(path: string, existing: ReadonlySet<string>): string {
	const dir = baseName(path);
	let name = dir;
	for (let n = 1; existing.has(name); n++) name = `${dir}-${n}`;
	return name;
}

const AGENT_KEY = storageKey("new-session-agent");
const MACHINE_KEY = storageKey("new-session-machine");

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

/** `known` says which of the two were read back rather than defaulted. */
export interface RememberedLaunch {
	agent: SessionLaunch;
	peerId: string;
	known: { agent: boolean; machine: boolean };
}

/** What the last session made from this browser was started with. */
export function rememberedLaunch(): RememberedLaunch {
	const agent = read(AGENT_KEY);
	const known = ([...AGENT_PROVIDER_IDS, PLAIN_SHELL] as string[]).includes(agent ?? "");
	const machine = read(MACHINE_KEY);
	return {
		agent: known ? (agent as SessionLaunch) : DEFAULT_AGENT_PROVIDER,
		peerId: machine || LOCAL_PEER_ID,
		known: { agent: known, machine: !!machine },
	};
}

export function rememberLaunch(agent: SessionLaunch, peerId: string) {
	try {
		localStorage.setItem(AGENT_KEY, agent);
		localStorage.setItem(MACHINE_KEY, peerId);
	} catch {
		/* a full or blocked store only loses the default */
	}
}

/** A folder chosen to start in, with the machine it was chosen on. */
export interface Choice {
	peerId: string;
	path: string;
	/** Not there yet: made when the session is started. */
	create?: boolean;
}

/**
 * The choice as it stands for the machine now selected. An answer from a
 * machine asked before the selection changed arrives late, and its path
 * means nothing on another machine.
 */
export function choiceOn(choice: Choice | null, peerId: string): Choice | null {
	return choice?.peerId === peerId ? choice : null;
}

/** What a picker for `from` reports: a choice replaces any, and "none" clears only that machine's own. */
export function nextChoice(prev: Choice | null, from: string, picked: { path: string; create?: boolean } | null): Choice | null {
	if (picked) return { peerId: from, path: picked.path, create: picked.create };
	return prev?.peerId === from ? null : prev;
}

const RECENT_ROWS_KEY = storageKey("new-session-recent-rows");

/** How many recent rows this machine had last time: the room kept for them until the history arrives. */
export function rememberedRecentRows(peerId: string): number {
	try {
		const n = (JSON.parse(read(RECENT_ROWS_KEY) ?? "{}") as Record<string, unknown>)[peerId];
		return typeof n === "number" && n >= 0 && n <= RECENT_MAX ? n : RECENT_MAX;
	} catch {
		return RECENT_MAX;
	}
}

export function rememberRecentRows(peerId: string, rows: number) {
	try {
		const all = JSON.parse(read(RECENT_ROWS_KEY) ?? "{}") as Record<string, number>;
		localStorage.setItem(RECENT_ROWS_KEY, JSON.stringify({ ...all, [peerId]: Math.min(rows, RECENT_MAX) }));
	} catch {
		/* the room kept is then the most */
	}
}

/**
 * What a new session opens with: the machine and agent used last, or this
 * machine when that one cannot be reached now. `lostMachine` names it, and
 * `same` says which of the two really are last time's.
 */
export function startingLaunch(
	remembered: RememberedLaunch,
	peers: { id: string; nickname: string; status: string }[],
): { agent: SessionLaunch; peerId: string; lostMachine: string | null; same: { agent: boolean; machine: boolean } } {
	const peer = peers.find((p) => p.id === remembered.peerId);
	const usable = remembered.peerId === LOCAL_PEER_ID || peer?.status === "online";
	return {
		agent: remembered.agent,
		peerId: usable ? remembered.peerId : LOCAL_PEER_ID,
		lostMachine: usable ? null : (peer?.nickname ?? null),
		same: { agent: remembered.known.agent, machine: remembered.known.machine && usable },
	};
}
