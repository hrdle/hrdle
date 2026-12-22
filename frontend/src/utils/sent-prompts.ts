import type { ConversationMessage } from "../../../shared/types";
import type { SentPrompt } from "../services/chat-drafts";
import { withoutImagePlaceholders } from "./image-placeholders";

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

/**
 * Takes out of `sent`, in the order they went, the prompts the transcript has
 * by now: one for each turn that says the same, so of two alike the first goes
 * first. What is left looks only at turns after those, and one the server has
 * not answered for stays, marked as recorded. The same array when nothing did.
 */
export function withoutRecorded(sent: SentPrompt[], messages: ConversationMessage[]): SentPrompt[] {
	if (sent.length === 0) return sent;
	const recorded = new Set<SentPrompt>(sent.filter((p) => p.recorded));
	const waiting = sent.filter((p) => !p.recorded).map((p) => ({
		p,
		text: lines(p.text),
		// Gone from what is held (it is read in pages), every turn is looked at.
		from: p.afterId ? messages.findIndex((m) => m.id === p.afterId) : -1,
	}));
	let last = -1;
	for (const [i, m] of messages.entries()) {
		if (!isOwnTurn(m)) continue;
		const open = () => waiting.filter((w) => w.from < i && !recorded.has(w.p));
		if (open().length === 0) continue;
		const cut = m.content.endsWith(CUT);
		let said = lines(cut ? m.content.slice(0, -CUT.length) : m.content);
		const take = (w: { p: SentPrompt }) => {
			recorded.add(w.p);
			last = i;
		};
		const same = open().find(
			(w) =>
				w.text === said ||
				(cut && w.text.startsWith(said)) ||
				(w.text.startsWith("!") && said === `Input: ${w.text.slice(1).trim()}`),
		);
		if (same) {
			take(same);
			continue;
		}
		// Prompts that waited for a turn to end can be written as one.
		for (const w of open()) {
			const at = w.text ? `\n${said}\n`.indexOf(`\n${w.text}\n`) : -1;
			if (at < 0) continue;
			take(w);
			said = `${said.slice(0, at)}${said.slice(at + w.text.length)}`;
		}
		if (last === i || !said.startsWith("/")) continue;
		// A command comes back under its full name, or with its arguments put otherwise.
		const command = open().find((w) => w.text.startsWith("/"));
		if (command) take(command);
	}
	if (last < 0 && !sent.some((p) => p.recorded && !p.sending)) return sent;
	const after = last < 0 ? undefined : messages[last].id;
	return sent.flatMap((p) => {
		if (recorded.has(p)) return p.sending ? [p.recorded ? p : { ...p, recorded: true }] : [];
		return [after && (waiting.find((w) => w.p === p)?.from ?? -1) < last ? { ...p, afterId: after } : p];
	});
}
