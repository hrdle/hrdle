import type { ConversationMessage } from "../../../shared/types";
import type { SentAfter, SentPrompt } from "../services/chat-drafts";
import { withoutImagePlaceholders } from "./image-placeholders";

/** A conversation as it is held now; see `ConversationPages`. */
export interface HeldConversation {
	messages: ConversationMessage[];
	window?: object;
	above?: number;
}

/** How the server ends a turn it cut short. */
const CUT = "\n...(truncated)...";

const lines = (text: string) =>
	withoutImagePlaceholders(text)
		.split("\n")
		.map((l) => l.replace(/\s+/g, " ").trim())
		.filter(Boolean)
		.join("\n");

const isOwnTurn = (m: ConversationMessage) =>
	m.role === "user" &&
	!m.system &&
	!m.summary &&
	!m.commandOutput &&
	(!!m.content || !!m.images?.length) &&
	!m.toolResult?.length;

const timeOf = (m: ConversationMessage) => (m.timestamp ? Date.parse(m.timestamp) : Number.NaN);

/** The end of the first `count` messages held, for telling later what came after them. */
export function endOf({ messages, window, above = 0 }: HeldConversation, count = messages.length): SentAfter {
	if (!window) return {};
	const held = messages.slice(0, count);
	const time = Math.max(...held.map(timeOf).filter((t) => !Number.isNaN(t)));
	return {
		place: { window, count: count - above },
		id: held[held.length - 1]?.id,
		time: Number.isFinite(time) ? time : undefined,
	};
}

/** Tells whether message `i` came after `after`; null when nothing in what is held can. */
function cameAfter(after: SentAfter, { messages, window, above = 0 }: HeldConversation): ((i: number) => boolean) | null {
	const { place, id, time } = after;
	if (place && place.window === window) return (i) => i >= above + place.count;
	const at = id ? messages.findIndex((m) => m.id === id) : -1;
	if (at >= 0) return (i) => i > at;
	if (time === undefined || !messages.some((m) => timeOf(m))) return null;
	return (i) => timeOf(messages[i]) > time;
}

/**
 * Takes out of `sent`, in the order they went, the prompts the transcript has
 * by now: one for each turn that says the same, so of two alike the first goes
 * first. Only a turn known to have come after a prompt was sent is taken for
 * it, as the same words are often said again. What is left looks only at turns
 * after those, and one the server has not answered for stays, marked as
 * recorded. One sent before there was anything to place it by is looked for
 * after what is held now. The same array when nothing changed.
 */
export function withoutRecorded(sent: SentPrompt[], held: HeldConversation): SentPrompt[] {
	if (sent.length === 0) return sent;
	const { messages } = held;
	const recorded = new Map<SentPrompt, "certain" | "likely">();
	for (const p of sent) if (p.recorded) recorded.set(p, p.recorded);
	const waiting = sent
		// One on its way back to the box did not go, whatever the transcript says.
		.filter((p) => !p.recorded && !p.returning)
		.map((p) => ({ p, text: lines(p.text), after: cameAfter(p.after, held) }));
	const isOpen = (w: (typeof waiting)[number], i: number) =>
		!recorded.has(w.p) && (w.after ? w.after(i) : !!w.p.after.begins);
	let last = -1;
	for (const [i, m] of messages.entries()) {
		if (!isOwnTurn(m)) continue;
		const open = () => waiting.filter((w) => isOpen(w, i));
		if (open().length === 0) continue;
		const cut = m.content.endsWith(CUT);
		let said = lines(cut ? m.content.slice(0, -CUT.length) : m.content);
		const take = (w: { p: SentPrompt }, as: "certain" | "likely") => {
			recorded.set(w.p, as);
			last = i;
		};
		const same = open().find(
			(w) =>
				w.text === said ||
				(cut && w.text.startsWith(said)) ||
				(w.text.startsWith("!") && said === `Input: ${w.text.slice(1).trim()}`),
		);
		if (same) {
			take(same, same.after ? "certain" : "likely");
			continue;
		}
		// Prompts that waited for a turn to end can be written as one.
		for (const w of open()) {
			const at = w.text ? `\n${said}\n`.indexOf(`\n${w.text}\n`) : -1;
			if (at < 0) continue;
			take(w, "likely");
			said = `${said.slice(0, at)}${said.slice(at + w.text.length)}`;
		}
		if (last === i || !said.startsWith("/")) continue;
		// A command comes back under its full name, or with its arguments put otherwise.
		const command = open().find((w) => w.text.startsWith("/"));
		if (command) take(command, "likely");
	}
	const unplaced = (p: SentPrompt) =>
		!!held.window && !p.after.begins && waiting.some((w) => w.p === p && !w.after);
	if (last < 0 && !sent.some((p) => (p.recorded && !p.sending) || unplaced(p))) return sent;
	const passed = (p: SentPrompt) => last >= 0 && waiting.some((w) => w.p === p && isOpen(w, last));
	return sent.flatMap((p) => {
		const as = recorded.get(p);
		if (as) return p.sending ? [p.recorded ? p : { ...p, recorded: as }] : [];
		if (unplaced(p)) return [{ ...p, after: endOf(held) }];
		return [passed(p) ? { ...p, after: endOf(held, last + 1) } : p];
	});
}
