import { describe, expect, test } from "bun:test";
import { type ExtendedSessionResponse, LOCAL_PEER_ID } from "../../../shared/types";
import { isPeerMain, mainTally } from "./main-session";

describe("isPeerMain", () => {
	test("a main served by another machine is a peer's main", () => {
		expect(isPeerMain({ main: true, peerId: "p_979b51b2" })).toBe(true);
	});

	test("this machine's main is not, with or without the local peer id", () => {
		expect(isPeerMain({ main: true })).toBe(false);
		expect(isPeerMain({ main: true, peerId: LOCAL_PEER_ID })).toBe(false);
	});

	test("a peer's ordinary workspace is not", () => {
		expect(isPeerMain({ main: false, peerId: "p_979b51b2" })).toBe(false);
		expect(isPeerMain({ peerId: "p_979b51b2" })).toBe(false);
	});
});

describe("mainTally", () => {
	const s = (over: Partial<ExtendedSessionResponse>): ExtendedSessionResponse => ({
		id: "s",
		name: "s",
		createdAt: "",
		lastAccessedAt: "",
		state: "idle",
		...over,
	});

	test("one state per other session on this machine, the soonest-needed first", () => {
		expect(
			mainTally([
				s({ main: true, indicatorState: "waiting_input" }),
				s({ indicatorState: "completed", unseen: true }),
				s({ indicatorState: "processing" }),
				s({ indicatorState: "waiting_input" }),
				s({ indicatorState: "completed" }),
				s({ peerId: "p_1", indicatorState: "waiting_input" }),
				s({ state: "lost", indicatorState: "waiting_input" }),
			]),
		).toEqual(["needsYou", "working", "unseen", "idle"]);
	});
});
