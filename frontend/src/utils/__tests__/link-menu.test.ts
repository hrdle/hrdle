import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { handleExternalLinkClick, ownedHref, peerOrigin } from "../link-menu";
import { OPEN_SPACES_EVENT, type OpenSpacesDetail } from "../spaces";
import { OPEN_WORKSPACE_EVENT, type OpenWorkspaceDetail } from "../workspace-link";

const HERE = "https://here.ts.net:5924";
const PEER = "https://mac.ts.net:5924";
const MAC = { peerId: "p_mac", origin: PEER };

describe("peerOrigin", () => {
	test("the origin of a registered peer URL", () => {
		expect(peerOrigin("https://mac.ts.net:5924/")).toBe(PEER);
	});

	test("nothing for this server or an unreadable URL", () => {
		expect(peerOrigin("self")).toBeUndefined();
		expect(peerOrigin(undefined)).toBeUndefined();
		expect(peerOrigin("not a url")).toBeUndefined();
	});
});

describe("ownedHref", () => {
	test("a root-relative link in a peer chat points at the peer", () => {
		expect(ownedHref("/spaces/habits/", MAC)).toBe(`${PEER}/spaces/habits/`);
		expect(ownedHref("/?workspace=w1", MAC)).toBe(`${PEER}/?workspace=w1`);
	});

	test("other links, and links in this server's chat, are left as written", () => {
		expect(ownedHref("https://example.com/x", MAC)).toBe("https://example.com/x");
		expect(ownedHref("//example.com/x", MAC)).toBe("//example.com/x");
		expect(ownedHref("/spaces/habits/", undefined)).toBe("/spaces/habits/");
		expect(ownedHref("/spaces/habits/", { peerId: "p_mac" })).toBe("/spaces/habits/");
	});
});

describe("handleExternalLinkClick", () => {
	let events: Event[];
	const saved = { window: globalThis.window, navigator: globalThis.navigator };

	beforeEach(() => {
		events = [];
		Object.assign(globalThis, {
			window: {
				location: { origin: HERE },
				matchMedia: () => ({ matches: false }),
				dispatchEvent: (e: Event) => {
					events.push(e);
					return true;
				},
			},
			navigator: {},
		});
	});

	afterEach(() => {
		Object.assign(globalThis, saved);
	});

	function click(href: string, owner?: Parameters<typeof handleExternalLinkClick>[1]) {
		let prevented = false;
		handleExternalLinkClick(
			{
				currentTarget: { href } as HTMLAnchorElement,
				preventDefault: () => {
					prevented = true;
				},
			},
			owner,
		);
		return prevented;
	}

	test("a space link in this server's chat opens this server's space", () => {
		expect(click(`${HERE}/spaces/habits/`)).toBe(true);
		expect(events[0].type).toBe(OPEN_SPACES_EVENT);
		expect((events[0] as CustomEvent<OpenSpacesDetail>).detail).toEqual({ name: "habits", peerId: undefined });
	});

	test("a space link in a peer chat opens the peer's space", () => {
		expect(click(`${PEER}/spaces/habits/`, MAC)).toBe(true);
		expect((events[0] as CustomEvent<OpenSpacesDetail>).detail).toEqual({ name: "habits", peerId: "p_mac" });
	});

	test("before the peer's origin is known, the relative link still opens the peer's space", () => {
		expect(click(`${HERE}/spaces/habits/`, { peerId: "p_mac" })).toBe(true);
		expect((events[0] as CustomEvent<OpenSpacesDetail>).detail).toEqual({ name: "habits", peerId: "p_mac" });
	});

	test("a workspace link in a peer chat opens the peer's workspace", () => {
		expect(click(`${PEER}/?workspace=w5Q`, MAC)).toBe(true);
		expect(events[0].type).toBe(OPEN_WORKSPACE_EVENT);
		expect((events[0] as CustomEvent<OpenWorkspaceDetail>).detail).toEqual({ workspaceId: "w5Q", peerId: "p_mac" });
	});

	test("this server's space link in a peer chat is not taken for the peer's", () => {
		expect(click(`${HERE}/spaces/habits/`, MAC)).toBe(false);
		expect(events).toHaveLength(0);
	});
});
