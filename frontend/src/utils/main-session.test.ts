import { describe, expect, test } from "bun:test";
import { LOCAL_PEER_ID } from "../../../shared/types";
import { isPeerMain } from "./main-session";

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
