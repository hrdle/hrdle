import { describe, expect, test } from "bun:test";
import { spaceNameFromUrl } from "../spaces";

const ORIGIN = "https://host.ts.net:5924";

describe("spaceNameFromUrl", () => {
	test("reads a space link, relative or absolute, with or without a sub-path", () => {
		expect(spaceNameFromUrl("/spaces/keys/", ORIGIN)).toBe("keys");
		expect(spaceNameFromUrl(`${ORIGIN}/spaces/keys`, ORIGIN)).toBe("keys");
		expect(spaceNameFromUrl(`${ORIGIN}/spaces/meal-plan/week?x=1`, ORIGIN)).toBe("meal-plan");
	});

	test("leaves other links alone", () => {
		expect(spaceNameFromUrl("https://example.com/spaces/keys/", ORIGIN)).toBeNull();
		expect(spaceNameFromUrl("/api/spaces", ORIGIN)).toBeNull();
		expect(spaceNameFromUrl("/spaces/", ORIGIN)).toBeNull();
		expect(spaceNameFromUrl("/spaces/Bad Name/", ORIGIN)).toBeNull();
	});
});
