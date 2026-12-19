import { describe, expect, test } from "bun:test";
import type { BlockInfo, ExtendedSessionResponse } from "../../../shared/types";
import {
	cardPanes,
	namedPanes,
	nearlyFullContext,
	paneGroups,
	cardLead,
	countGroups,
	paneCounts,
	paneState,
	paneStatement,
	pickLeadPane,
	saysInCard,
	windowName,
} from "./session-card";

const pane = (blockId: string, over: Partial<BlockInfo> = {}): BlockInfo => ({
	blockId,
	agent: "claude",
	isActive: false,
	indicatorState: "completed",
	...over,
});

const session = (over: Partial<ExtendedSessionResponse> = {}): ExtendedSessionResponse => ({
	id: "s",
	name: "s",
	createdAt: "",
	lastAccessedAt: "",
	state: "idle",
	...over,
});

const win = (id: string, label: string, active = false) => ({ id, label, blockCount: 1, active });

describe("cardPanes", () => {
	test("a lone pane carries what the server put on the session", () => {
		const [only] = cardPanes(
			session({
				blocks: [pane("a")],
				ccRecap: "done",
				ccRecapAt: "2026-12-16T00:00:00Z",
				metrics: { contextPercent: 86 },
				bridgeSessionId: "bridge",
			}),
		);
		expect(only.recap).toBe("done");
		expect(only.metrics?.contextPercent).toBe(86);
		expect(only.bridgeSessionId).toBe("bridge");
	});

	test("with several panes the session's summary belongs to none of them", () => {
		const panes = cardPanes(session({ blocks: [pane("a"), pane("b")], ccRecap: "whose?" }));
		expect(panes.map((p) => p.recap)).toEqual([undefined, undefined]);
	});

	test("a session listed without panes is read as one", () => {
		expect(cardPanes(session({ agent: "codex", indicatorState: "processing" }))).toMatchObject([
			{ blockId: "", agent: "codex", indicatorState: "processing" },
		]);
	});
});

describe("pickLeadPane", () => {
	test("waiting, then working, then finished unseen, then the latest to speak", () => {
		const idle = pane("idle", { recap: "x", recapAt: "2026-12-16T05:00:00Z" });
		const older = pane("older", { recap: "x", recapAt: "2026-12-16T01:00:00Z" });
		const unseen = pane("unseen", { unseen: true });
		const working = pane("working", { indicatorState: "processing" });
		const waiting = pane("waiting", { indicatorState: "waiting_input" });
		expect(pickLeadPane([older, idle, unseen, working, waiting])?.blockId).toBe("waiting");
		expect(pickLeadPane([older, idle, unseen, working])?.blockId).toBe("working");
		expect(pickLeadPane([older, idle, unseen])?.blockId).toBe("unseen");
		expect(pickLeadPane([older, idle])?.blockId).toBe("idle");
	});

	test("of two that wait, the one that asked last, whatever it said before", () => {
		const earlier = pane("earlier", {
			indicatorState: "waiting_input", asking: "A?", statusSince: "2026-12-16T01:00:00Z",
			reply: { text: "x", at: "2026-12-16T00:59:00Z" },
		});
		const later = pane("later", {
			indicatorState: "waiting_input", asking: "B?", statusSince: "2026-12-16T03:00:00Z",
		});
		expect(pickLeadPane([earlier, later])?.blockId).toBe("later");
	});

	test("a focused shell does not speak over an agent", () => {
		const shell = pane("shell", { agent: undefined, currentCommand: "zsh", isActive: true });
		expect(pickLeadPane([shell, pane("agent")])?.blockId).toBe("agent");
		expect(pickLeadPane([shell])?.blockId).toBe("shell");
	});
});

describe("paneStatement", () => {
	const say = (p: BlockInfo, s = session()) => paneStatement(s, p, [p]);

	test("the newer of the recap and the last reply, without its Markdown", () => {
		const recap = { recap: "**recap**", recapAt: "2026-12-16T02:00:00Z" };
		expect(say(pane("a", { ...recap, reply: { text: "later", at: "2026-12-16T03:00:00Z" } }))?.text).toBe("later");
		expect(say(pane("a", { ...recap, reply: { text: "earlier", at: "2026-12-16T01:00:00Z" } }))?.text).toBe("recap");
	});

	test("a reply, plain already, is not read as Markdown again", () => {
		expect(say(pane("a", { reply: { text: "fixed __init__" } }))?.text).toBe("fixed __init__");
	});

	test("a question outranks what was said before it, only while it waits", () => {
		const asked = { asking: "Deploy?", reply: { text: "Built it" } };
		expect(say(pane("a", { ...asked, indicatorState: "waiting_input" }))?.text).toBe("Deploy?");
		expect(say(pane("a", asked))?.text).toBe("Built it");
	});

	test("the person's own prompt stands in, marked, and only for the pane it was sent to", () => {
		const s = session({ ccSessionId: "one", ccFirstPrompt: "please" });
		expect(say(pane("a"), s)).toEqual({ text: "please", fromPrompt: true });
		const other = pane("b", { agentSessionId: "two" });
		expect(paneStatement(s, other, [pane("a", { agentSessionId: "one" }), other])).toBeUndefined();
	});
});

describe("windows", () => {
	test("only a name somebody gave is a name", () => {
		const windows = [win("w1", "1"), win("w2", "codex-crane")];
		expect(windowName(windows, "w1")).toBeUndefined();
		expect(windowName(windows, "w2")).toBe("codex-crane");
		expect(windowName(undefined, "w1")).toBeUndefined();
	});

	const area = (x: number) => ({ x, y: 0, w: 0.5, h: 1 });

	test("panes group by window, split where two have a place on screen", () => {
		const groups = paneGroups(session({ windows: [win("w1", "1", true), win("w2", "2")] }), [
			pane("a", { windowId: "w1" }),
			pane("b", { windowId: "w2", area: area(0) }),
			pane("c", { windowId: "w2", area: area(0.5) }),
			// Floating over w1's only tiled pane.
			pane("over", { windowId: "w1" }),
		]);
		expect(groups.map((g) => [g.panes.map((p) => p.blockId), g.split])).toEqual([
			[["a", "over"], false],
			[["b", "c"], true],
		]);
	});

	test("a pane whose window is unknown is listed all the same", () => {
		const groups = paneGroups(session({ windows: [win("w1", "1", true), win("w2", "2")] }), [
			pane("gone", { windowId: "w9" }),
			pane("a", { windowId: "w1" }),
			pane("old"),
		]);
		expect(groups.map((g) => g.panes.map((p) => p.blockId))).toEqual([["a", "old"], ["gone"]]);
	});
});

describe("namedPanes", () => {
	test("leaves out the least urgent and keeps the order of the rest", () => {
		const panes = [
			pane("a"),
			pane("b", { unseen: true }),
			pane("shell", { agent: undefined }),
			pane("c"),
			pane("d", { indicatorState: "waiting_input" }),
		];
		const { shown, hidden } = namedPanes(panes, 2);
		expect(shown.map((p) => p.blockId)).toEqual(["b", "d"]);
		expect(hidden).toBe(3);
		expect(namedPanes(panes, 4).shown.map((p) => p.blockId)).toEqual(["a", "b", "c", "d"]);
		expect(namedPanes(panes, 5).hidden).toBe(0);
	});

	test("the pane the card speaks for is always named", () => {
		const panes = [pane("a"), pane("b"), pane("c"), pane("lead")];
		expect(namedPanes(panes, 3, panes[3]).shown.map((p) => p.blockId)).toEqual(["a", "b", "lead"]);
	});
});

describe("paneState", () => {
	const waiting = pane("a", { indicatorState: "waiting_input" });

	test("names what the session's own agent waits for, under Needs you", () => {
		const of = (waitingToolName?: string) => paneState({ waitingToolName }, waiting, true);
		expect(of("AskUserQuestion")).toEqual({ group: "needsYou", reason: "question" });
		expect(of("ExitPlanMode")).toEqual({ group: "needsYou", reason: "plan" });
		expect(of("Bash")).toEqual({ group: "needsYou", reason: "permission" });
		expect(of("UserInput")).toEqual({ group: "needsYou" });
		expect(of()).toEqual({ group: "needsYou" });
	});

	test("does not lend that reason to another pane, nor to one not waiting", () => {
		expect(paneState({ waitingToolName: "Bash" }, waiting, false)).toEqual({ group: "needsYou" });
		expect(paneState({ waitingToolName: "Bash" }, pane("b", { unseen: true }), true)).toEqual({ group: "unseen" });
	});
});

describe("cardLead", () => {
	test("the row's words and its tap are the same pane's: the question over a newer recap", () => {
		const s = session({
			waitingToolName: "AskUserQuestion",
			ccSessionId: "q",
			blocks: [
				pane("done", { unseen: true, recap: "finished the search", recapAt: "2026-12-20T10:05:00Z" }),
				pane("ask", {
					agentSessionId: "q",
					indicatorState: "waiting_input",
					asking: "users or accounts?",
					statusSince: "2026-12-20T10:00:00Z",
					recap: "an older summary",
				}),
			],
		});
		const lead = cardLead(s);
		expect(lead.pane?.blockId).toBe("ask");
		expect(lead.state).toEqual({ group: "needsYou", reason: "question" });
		expect(lead.statement?.text).toBe("users or accounts?");
	});

	test("a session with no pane that reports takes the session's own reading", () => {
		const s = session({ indicatorState: "processing", blocks: [pane("sh", { agent: undefined, currentCommand: "zsh" })] });
		expect(cardLead(s).state.group).toBe("working");
	});
});

describe("paneCounts", () => {
	test("keeps an unseen finish beside a question, in the order a person needs them", () => {
		const panes = [
			pane("a", { unseen: true }),
			pane("b", { indicatorState: "waiting_input" }),
			pane("c", { indicatorState: "processing" }),
			pane("d", { unseen: true }),
			pane("e"),
		];
		expect(paneCounts(panes, panes[1])).toEqual([
			{ group: "needsYou", count: 1 },
			{ group: "working", count: 1 },
			{ group: "unseen", count: 2 },
		]);
	});

	test("counts the lead too, so three unseen panes read as three", () => {
		const panes = [pane("a", { unseen: true }), pane("b", { unseen: true }), pane("c", { unseen: true })];
		expect(paneCounts(panes, panes[0])).toEqual([{ group: "unseen", count: 3 }]);
	});

	test("says nothing when only the lead has a state to tell, or the rest report nothing", () => {
		expect(paneCounts([pane("a", { unseen: true }), pane("b")], undefined)).toEqual([{ group: "unseen", count: 1 }]);
		const lead = pane("a", { unseen: true });
		expect(paneCounts([lead, pane("b")], lead)).toEqual([]);
		expect(paneCounts([lead, pane("sh", { agent: undefined, unseen: true })], lead)).toEqual([]);
	});

	test("idle is never counted", () => {
		expect(countGroups(["idle", "idle"])).toEqual([]);
	});
});

describe("saysInCard", () => {
	test("finds words across the marks the card takes out, and the source as written", () => {
		const s = session({ blocks: [pane("a", { recap: "the [live page](https://example.com/x) **now** changes" })] });
		expect(saysInCard(s, "Live page now")).toBe(true);
		expect(saysInCard(s, "example.com")).toBe(true);
		expect(saysInCard(s, "tomorrow")).toBe(false);
	});
});

describe("nearlyFullContext", () => {
	test("the fullest pane, from 80 percent", () => {
		const at = (contextPercent: number) => pane("a", { metrics: { contextPercent } });
		expect(nearlyFullContext([at(79.9), pane("b")])).toBeUndefined();
		expect(nearlyFullContext([at(81), at(92)])).toBe(92);
	});
});
