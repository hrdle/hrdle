import { describe, expect, test } from "bun:test";
import { workspaceIdFromUrl } from "../workspace-link";

const ORIGIN = "https://host.ts.net:5924";

describe("workspaceIdFromUrl", () => {
	test("reads a workspace link, relative or absolute", () => {
		expect(workspaceIdFromUrl("/?workspace=w9A", ORIGIN)).toBe("w9A");
		expect(workspaceIdFromUrl(`${ORIGIN}/?workspace=w8Z&x=1`, ORIGIN)).toBe("w8Z");
	});

	test("leaves other links alone", () => {
		expect(workspaceIdFromUrl("https://example.com/?workspace=w9A", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/spaces/x/?workspace=w9A", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/?workspace=", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/?workspace=a%20b", ORIGIN)).toBeNull();
	});
});
