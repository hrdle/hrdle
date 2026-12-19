import { useCallback, useMemo, useRef } from "react";
import type { AgentProvider, FileInfo } from "../../../shared/types";
import { LOCAL_PEER_ID } from "../../../shared/types";
import { usePaneCommands } from "../components/chat/SlashPalette";
import { API_BASE, authFetch } from "../services/api";

/** One chip in the band for a `/` or `@` word. */
export interface WordCandidate {
	label: string;
	/** What replaces the word, without the trailing space. */
	text: string;
	/** A folder: picking it keeps the word open for the next level. */
	open?: boolean;
}

/**
 * What the band offers while a word is typed, supplied by whoever hosts the
 * keyboard. A host leaves out what it already shows another way: the chat has
 * its own `/` palette.
 */
export interface WordSource {
	/** Candidates for a word starting with `/`. */
	slash?: (word: string) => WordCandidate[];
	/** Candidates for the text after `@`. */
	at?: (query: string) => Promise<WordCandidate[]>;
	/** Text offered while nothing is being typed: a shell's usual commands. */
	quick?: readonly string[];
}

/** The pane a terminal's input bar types into, as far as the keyboard needs to know it. */
export interface KeyboardPane {
	blockId?: string;
	agent?: AgentProvider;
	cwd?: string;
}

const MAX = 30;

/**
 * Claude Code's built-ins that draw a screen of their own. The chat's palette
 * leaves them out because a chat cannot show that screen; a terminal can.
 */
const CLAUDE_SCREEN_COMMANDS = [
	"resume",
	"permissions",
	"agents",
	"mcp",
	"plugin",
	"memory",
	"hooks",
	"status",
	"doctor",
	"help",
	"init",
	"review",
	"add-dir",
	"login",
	"exit",
] as const;

/** What a shell pane offers with nothing typed. A space either side marks a piece of a command line. */
export const SHELL_QUICK = [
	"git status",
	"git diff",
	"ls -la",
	"cd ..",
	" | grep ",
	" && ",
	"~/",
	"--help",
] as const;

/**
 * Entries of the folder `query` names, matching the name being typed after its
 * last `/`. Hidden ones only once the name starts with a dot, as a shell does.
 */
export function fileCandidates(query: string, entries: FileInfo[]): WordCandidate[] {
	const cut = query.lastIndexOf("/") + 1;
	const dir = query.slice(0, cut);
	const name = query.slice(cut).toLowerCase();
	return entries
		.filter((f) => (name.startsWith(".") || !f.isHidden) && f.name.toLowerCase().startsWith(name))
		.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name))
		.slice(0, MAX)
		.map((f) =>
			f.type === "directory"
				? { label: `${f.name}/`, text: `${dir}${f.name}/`, open: true }
				: { label: f.name, text: `${dir}${f.name}` },
		);
}

function joinPath(base: string, rel: string): string {
	if (rel.startsWith("/")) return rel;
	return `${base.replace(/\/$/, "")}/${rel}`.replace(/\/$/, "") || "/";
}

/**
 * The band's candidates for a terminal pane: its agent's commands after `/`,
 * files under its directory after `@`, and a shell's usual commands when no
 * agent is running.
 */
export function usePaneWordSource({
	sessionId,
	blockId,
	peerId,
	agent,
	cwd,
	slash = true,
	quick = true,
}: {
	sessionId: string;
	blockId?: string;
	peerId?: string;
	agent?: AgentProvider;
	cwd?: string;
	/** Off where the host has a `/` list of its own. */
	slash?: boolean;
	/** Off where nothing typed is a shell command. */
	quick?: boolean;
}): WordSource {
	const commands = usePaneCommands(
		sessionId,
		blockId ?? "",
		peerId,
		slash && !!agent && !!blockId,
		agent === "claude",
	);
	const folders = useRef(new Map<string, Promise<FileInfo[]>>());
	const filesBase =
		peerId && peerId !== LOCAL_PEER_ID
			? `${API_BASE}/api/peers/${encodeURIComponent(peerId)}/files`
			: `${API_BASE}/api/files`;

	const list = useCallback(
		(path: string): Promise<FileInfo[]> => {
			const cached = folders.current.get(path);
			if (cached) return cached;
			const loaded = authFetch(`${filesBase}/list?${new URLSearchParams({ path })}`)
				.then((res) => (res.ok ? res.json() : { files: [] }))
				.then((data: { files?: FileInfo[] }) => data.files ?? [])
				.catch(() => [] as FileInfo[]);
			folders.current.set(path, loaded);
			// A folder's listing is kept for a minute: long enough for one word, short enough to see new files.
			window.setTimeout(() => folders.current.delete(path), 60_000);
			return loaded;
		},
		[filesBase],
	);

	return useMemo<WordSource>(() => {
		const source: WordSource = {};
		if (slash && agent) {
			source.slash = (word) =>
				[
					...new Set([
						...commands.filter((c) => !c.sigil).map((c) => `/${c.name}`),
						...(agent === "claude" ? CLAUDE_SCREEN_COMMANDS.map((c) => `/${c}`) : []),
					]),
				]
					.filter((name) => name.startsWith(word))
					.slice(0, MAX)
					.map((name) => ({ label: name, text: name }));
		}
		if (cwd) {
			source.at = async (query) => {
				const cut = query.lastIndexOf("/") + 1;
				return fileCandidates(query, await list(joinPath(cwd, query.slice(0, cut))));
			};
		}
		if (quick && !agent) source.quick = SHELL_QUICK;
		return source;
	}, [agent, commands, cwd, list, quick, slash]);
}
