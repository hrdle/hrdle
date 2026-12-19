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
	entry("my file.txt"),
	entry("old stuff", "directory"),
];

describe("file candidates for @", () => {
	test("lists folders first and leaves hidden files out", () => {
		expect(fileCandidates("", folder).map((c) => c.label)).toEqual([
			"old stuff/",
			"scripts/",
			"src/",
			"my file.txt",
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

	test("quotes a name with a space for an agent, and escapes it for a shell", () => {
		expect(fileCandidates("my", folder)[0].text).toBe('"my file.txt"');
		expect(fileCandidates("my", folder, true)[0].text).toBe("my\\ file.txt");
	});

	test("a folder that had to be quoted ends the word", () => {
		const [old] = fileCandidates("ol", folder);
		expect(old).toEqual({ label: "old stuff/", text: '"old stuff/"' });
		expect(fileCandidates("sc", folder, true)[0]).toMatchObject({ text: "scripts/", open: true });
	});
});
