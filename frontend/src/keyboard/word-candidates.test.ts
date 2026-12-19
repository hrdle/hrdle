import { describe, expect, test } from "bun:test";
import type { FileInfo } from "../../../shared/types";
import { fileCandidates } from "./word-candidates";

const entry = (name: string, type: "file" | "directory" = "file"): FileInfo => ({
	name,
	path: `/w/${name}`,
	type,
	size: 0,
	modifiedAt: "",
	isHidden: name.startsWith("."),
});

const folder = [
	entry("src", "directory"),
	entry("README.md"),
	entry("routes.ts"),
	entry(".env"),
	entry("scripts", "directory"),
];

describe("file candidates for @", () => {
	test("lists folders first and leaves hidden files out", () => {
		expect(fileCandidates("", folder).map((c) => c.label)).toEqual([
			"scripts/",
			"src/",
			"README.md",
			"routes.ts",
		]);
	});

	test("matches the name being typed, case aside", () => {
		expect(fileCandidates("r", folder).map((c) => c.text)).toEqual(["README.md", "routes.ts"]);
	});

	test("keeps the folder typed so far and opens a folder", () => {
		expect(fileCandidates("src/s", folder)[0]).toEqual({ label: "scripts/", text: "src/scripts/", open: true });
	});

	test("shows hidden files once a dot is typed", () => {
		expect(fileCandidates(".", folder).map((c) => c.text)).toEqual([".env"]);
	});
});
