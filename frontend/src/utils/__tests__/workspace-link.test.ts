import { describe, expect, test } from "bun:test";
import { workspaceIdFromUrl } from "../workspace-link";

const ORIGIN = "https://host.ts.net:5924";

describe("workspaceIdFromUrl", () => {
	test("reads a workspace link, relative or absolute", () => {
		expect(workspaceIdFromUrl("/?workspace=w9A", ORIGIN)).toBe("w9A");
		expect(workspaceIdFromUrl(`${ORIGIN}/?workspace=w8Z&x=1`, ORIGIN)).toBe("w8Z");
	});

	test("reads a Rex session id, colon and all", () => {
		const id = "session:01a2493c-59ff-7e88-a32d-4fcae355a452";
		expect(workspaceIdFromUrl(`/?workspace=${id}`, ORIGIN)).toBe(id);
	});

	test("leaves other links alone", () => {
		expect(workspaceIdFromUrl("https://example.com/?workspace=w9A", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/spaces/x/?workspace=w9A", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/?workspace=", ORIGIN)).toBeNull();
		expect(workspaceIdFromUrl("/?workspace=a%20b", ORIGIN)).toBeNull();
	});
});
