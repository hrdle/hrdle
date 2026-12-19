import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { authFetch } from "../../services/api";
import { paneUrl } from "./pane-url";

export interface PaletteEntry {
	name: string;
	description?: string;
	kind: "builtin" | "command" | "skill";
	/** What the agent is typed with when it is not `/`: Codex mentions a skill as `$name`. */
	sigil?: "$";
}

export interface PaletteQuery {
	sigil: "/" | "$";
	word: string;
}

/**
 * Claude Code's built-in commands that do their work without a terminal, as
 * the Claude app offers them. `/plugin`, `/resume` and the like open screens
 * of their own, which a chat cannot show. `/exit` is left out too: here it
 * leaves the pane at a shell prompt the chat cannot type into.
 */
const BUILTINS = [
	"compact",
	"clear",
	"context",
	"usage",
	"model",
	"effort",
	"fast",
	"rename",
	"recap",
	"tasks",
	"config",
] as const;

/**
 * The pane's commands, read once per pane: they change rarely, and a stale
 * list costs a retype. The server answers for the pane's agent (Claude Code's
 * own commands and skills, Hermes's, or Codex's); the built-ins above are
 * Claude Code's and are offered to Claude alone.
 */
export function usePaneCommands(
	sessionId: string,
	blockId: string,
	peerId: string | undefined,
	wanted: boolean,
	claude: boolean,
	/** The pane's agent, where it can change under the same pane: another agent has other commands. */
	agent?: string,
): PaletteEntry[] {
	const { t } = useTranslation();
	const [custom, setCustom] = useState<PaletteEntry[]>([]);
	const loadedFor = useRef<string | null>(null);

	useEffect(() => {
		const key = `${peerId ?? ""}:${sessionId}:${blockId}:${agent ?? ""}`;
		if (!wanted || loadedFor.current === key) return;
		loadedFor.current = key;
		// A failed read is not remembered, so the next `/` asks again.
		const forget = () => {
			if (loadedFor.current === key) loadedFor.current = null;
			setCustom([]);
		};
		void authFetch(paneUrl(sessionId, blockId, peerId, "commands"))
			.then((res) => {
				if (!res.ok) throw new Error(`commands: ${res.status}`);
				return res.json();
			})
			.then((data: { commands?: PaletteEntry[] }) => setCustom(data.commands ?? []))
			.catch(forget);
	}, [sessionId, blockId, peerId, wanted, agent]);

	// The same list until something in it changes, so a candidate list made from
	// it does not start over on every render.
	return useMemo(() => {
		// Another agent's commands are its built-ins: no badge, as Claude's own have none.
		if (!claude) return custom.map((c) => (c.kind === "command" ? { ...c, kind: "builtin" as const } : c));
		const builtins: PaletteEntry[] = BUILTINS.map((name) => ({
			name,
			description: t(`conversation.slash.${name}`),
			kind: "builtin",
		}));
		const builtinNames = new Set<string>(BUILTINS);
		return [...builtins, ...custom.filter((c) => !builtinNames.has(c.name))];
	}, [claude, custom, t]);
}

/** The word being typed when the composer holds only `/word` or `$word` so far, else null. */
export function slashQuery(text: string): PaletteQuery | null {
	const m = /^([/$])([^\s/$]*)$/.exec(text);
	if (!m) return null;
	return { sigil: m[1] === "$" ? "$" : "/", word: (m[2] ?? "").toLowerCase() };
}

/** How an entry is typed into the composer. */
export function entrySigil(entry: PaletteEntry): "/" | "$" {
	return entry.sigil ?? "/";
}

export function filterEntries(entries: PaletteEntry[], query: PaletteQuery): PaletteEntry[] {
	const own = entries.filter((e) => entrySigil(e) === query.sigil);
	const word = query.word;
	const starts = own.filter((e) => e.name.toLowerCase().startsWith(word));
	const contains = own.filter(
		(e) => !e.name.toLowerCase().startsWith(word) && e.name.toLowerCase().includes(word),
	);
	return [...starts, ...contains];
}

interface SlashPaletteProps {
	entries: PaletteEntry[];
	active: number;
	onPick: (entry: PaletteEntry) => void;
	onHover: (index: number) => void;
	/** Hrdle's keyboard is up under the composer and takes the height it would use. */
	short?: boolean;
}

export function SlashPalette({ entries, active, onPick, onHover, short }: SlashPaletteProps) {
	const { t } = useTranslation();
	const listRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		listRef.current
			?.querySelector<HTMLElement>(`[data-index="${active}"]`)
			?.scrollIntoView({ block: "nearest" });
	}, [active]);

	if (entries.length === 0) return null;
	return (
		<div
			ref={listRef}
			role="listbox"
			aria-label={t("conversation.slashTitle")}
			className={`mx-auto mb-2 ${short ? "max-h-[22vh]" : "max-h-[45vh]"} max-w-3xl overflow-y-auto rounded-2xl border border-cv-border bg-cv-surface shadow-black/30 shadow-lg`}
			data-testid="chat-slash-palette"
		>
			{entries.map((entry, i) => (
				<button
					key={`${entry.kind}:${entry.name}`}
					type="button"
					role="option"
					aria-selected={i === active}
					data-index={i}
					// Keep the textarea focused so the soft keyboard stays up.
					onPointerDown={(e) => e.preventDefault()}
					onClick={() => onPick(entry)}
					onPointerEnter={() => onHover(i)}
					className={`flex w-full flex-col items-start gap-0.5 border-cv-border border-b px-3.5 py-2.5 text-left last:border-b-0 ${
						i === active ? "bg-cv-surface-hover" : ""
					}`}
				>
					<span className="flex items-center gap-2">
						<span className="text-[#e8957a] light:text-cv-accent text-[15px]">
							{entrySigil(entry)}
							{entry.name}
						</span>
						{entry.kind !== "builtin" && (
							<span className="rounded border border-cv-border px-1.5 text-[10px] text-cv-text-secondary">
								{t(entry.kind === "skill" ? "conversation.slashSkill" : "conversation.slashCommand")}
							</span>
						)}
					</span>
					{entry.description && (
						<span className="line-clamp-2 text-cv-text-muted text-xs">
							{entry.description}
						</span>
					)}
				</button>
			))}
		</div>
	);
}
