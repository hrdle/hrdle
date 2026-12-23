import { describe, expect, test } from "bun:test";
import { autoName, buildPlaces, choiceOn, filterPlaces, isPathQuery, nextChoice, searchParents, startingLaunch } from "./new-session-places";

const H = "/home/dev";

describe("the places a new session offers", () => {
	const places = buildPlaces({
		projects: [
			{ projectPath: `${H}/repos/old`, latestModified: "2026-01-01T00:00:00Z" },
			{ projectPath: `${H}/repos/api`, latestModified: "2026-03-01T00:00:00Z" },
			{ projectPath: `${H}/repos/undated` },
			{ projectPath: "-home-dev-broken", latestModified: "2026-04-01T00:00:00Z" },
		],
		sessions: [
			{ name: "orders", path: `${H}/repos/api` },
			{ name: "bot", path: `${H}/repos/bot` },
			{ name: "no folder" },
		],
		bookmarks: [`${H}/repos/bot`, `${H}/lab`],
	});

	test("lists the latest conversation first and each folder once", () => {
		expect(places.map((p) => [p.path.slice(H.length), p.kind])).toEqual([
			["/repos/api", "recent"],
			["/repos/old", "recent"],
			["/repos/bot", "open"],
			["/lab", "bookmark"],
		]);
	});

	test("names the open session on a recent folder", () => {
		expect(places[0].session).toBe("orders");
		expect(places[1].session).toBeUndefined();
	});

	test("keeps at most five recent folders", () => {
		const many = buildPlaces({
			projects: Array.from({ length: 9 }, (_, i) => ({ projectPath: `${H}/p${i}`, latestModified: `2026-01-0${i + 1}` })),
			sessions: [],
			bookmarks: [],
		});
		expect(many.map((p) => p.path)).toEqual([`${H}/p8`, `${H}/p7`, `${H}/p6`, `${H}/p5`, `${H}/p4`]);
	});

	test("looks beside the places and in home, never above home", () => {
		expect(searchParents(places, H)).toEqual([H, `${H}/repos`]);
		expect(searchParents([{ path: "/srv/site", kind: "open" }], H)).toEqual([H]);
	});

	test("a filter keeps matching places and adds the folders beside them", () => {
		const children = new Map([[`${H}/repos`, [`${H}/repos/api`, `${H}/repos/api-docs`, `${H}/repos/web`]]]);
		expect(filterPlaces(places, children, "API").map((p) => [p.path.slice(H.length), p.kind])).toEqual([
			["/repos/api", "recent"],
			["/repos/api-docs", "sibling"],
		]);
		expect(filterPlaces(places, children, "orders").map((p) => p.path)).toEqual([`${H}/repos/api`]);
		expect(filterPlaces(places, children, "  ")).toBe(places);
	});
});

test("a path starts with ~ or /", () => {
	expect(isPathQuery("~/repos")).toBe(true);
	expect(isPathQuery("/home/dev")).toBe(true);
	expect(isPathQuery("repos")).toBe(false);
});

test("a name already taken gets a number", () => {
	expect(autoName(`${H}/repos/api`, new Set())).toBe("api");
	expect(autoName(`${H}/repos/api`, new Set(["api", "api-1"]))).toBe("api-2");
});

describe("the machine a new session opens on", () => {
	const peers = [
		{ id: "local", nickname: "here", status: "online" },
		{ id: "mac", nickname: "mac-mini", status: "online" },
		{ id: "old", nickname: "laptop", status: "offline" },
	];
	const known = { agent: true, machine: true };
	test("is the one used last while it can be reached", () => {
		expect(startingLaunch({ agent: "codex", peerId: "mac", known }, peers)).toEqual({ agent: "codex", peerId: "mac", lostMachine: null, same: { agent: true, machine: true } });
	});
	test("is this one, naming the other, when that one is offline", () => {
		expect(startingLaunch({ agent: "claude", peerId: "old", known }, peers)).toEqual({ agent: "claude", peerId: "local", lostMachine: "laptop", same: { agent: true, machine: false } });
	});
	test("is this one, with nothing to name, when that one was removed", () => {
		expect(startingLaunch({ agent: "claude", peerId: "gone", known }, peers)).toEqual({ agent: "claude", peerId: "local", lostMachine: null, same: { agent: true, machine: false } });
	});
	test("is not called last time's when nothing was remembered", () => {
		const first = { agent: "claude" as const, peerId: "local", known: { agent: false, machine: false } };
		expect(startingLaunch(first, peers)).toEqual({ agent: "claude", peerId: "local", lostMachine: null, same: { agent: false, machine: false } });
	});
});

describe("a choice belongs to the machine it was made on", () => {
	test("another machine's choice is none here", () => {
		const choice = { peerId: "local", path: "/home/dev/repos" };
		expect(choiceOn(choice, "local")).toEqual(choice);
		expect(choiceOn(choice, "mac")).toBeNull();
		expect(choiceOn(null, "mac")).toBeNull();
	});

	test("a late answer keeps its own machine, and a late 'none' clears only that machine's", () => {
		const onMac = { peerId: "mac", path: "/Users/mac/work" };
		const late = nextChoice(onMac, "local", { path: "/home/dev/repos" });
		expect(choiceOn(late, "mac")).toBeNull();
		expect(nextChoice(onMac, "local", null)).toBe(onMac);
		expect(nextChoice(onMac, "mac", null)).toBeNull();
		expect(nextChoice(null, "mac", { path: "/x", create: true })).toEqual({ peerId: "mac", path: "/x", create: true });
	});
});
