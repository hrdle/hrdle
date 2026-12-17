import { describe, expect, test } from "bun:test";
import { isSendFileCall, sentCaption, sentFiles, sentSummary } from "./sent-files";

const ok = (output: string) => ({ output });

describe("sentFiles", () => {
	test("a delivered file, by the path the result names", () => {
		const files = ["/tmp/s/vid/cmp.mp4"];
		const result = ok("1 file delivered to user.\n  /tmp/s/vid/cmp.mp4 → file_uuid: 44f6dfbd-fc14");
		expect(sentFiles({ files }, result)).toEqual([{ path: "/tmp/s/vid/cmp.mp4", delivered: true }]);
	});

	test("relative paths take the absolute ones from the result", () => {
		const files = ["cad/plate.png", "cad/plate.stl"];
		const result = ok(
			"2 files delivered to user.\n  /home/u/bot/cad/plate.png → file_uuid: a\n  /home/u/bot/cad/plate.stl → file_uuid: b",
		);
		expect(sentFiles({ files }, result, "/somewhere/else").map((f) => f.path)).toEqual([
			"/home/u/bot/cad/plate.png",
			"/home/u/bot/cad/plate.stl",
		]);
	});

	test("relative paths the result does not name are resolved against the directory", () => {
		const result = ok("3 files delivered to user.");
		expect(sentFiles({ files: ["./a.png", "../b.pdf", "/c.md"] }, result, "/home/u/p").map((f) => f.path)).toEqual([
			"/home/u/p/a.png",
			"/home/u/b.pdf",
			"/c.md",
		]);
	});

	test("nothing while the call runs, or when it was refused", () => {
		const files = ["/tmp/a.png"];
		expect(sentFiles({ files }, undefined)).toEqual([]);
		expect(sentFiles({ files }, { output: 'Attachment "/tmp/a.png" does not exist.', isError: true })).toEqual([]);
	});

	test("a failed upload is not delivered, though the tool does not call it an error", () => {
		const files = ["/tmp/a b (1).png", "/tmp/b.png"];
		const result = ok(
			"2 files could NOT be delivered to the user:\n  /tmp/a b (1).png (0.3 MiB): upload failed: server returned 403\n  /tmp/b.png (0.2 MiB): upload failed: server returned 403\nTell the user the files were not delivered and why.",
		);
		expect(sentFiles({ files }, result)).toEqual([
			{ path: "/tmp/a b (1).png", delivered: false },
			{ path: "/tmp/b.png", delivered: false },
		]);
	});

	test("some delivered and some not", () => {
		const files = ["/tmp/a.png", "/tmp/b.png"];
		const result = ok(
			"1 file delivered to user.\n  /tmp/a.png → file_uuid: a\n1 file could NOT be delivered to the user:\n  /tmp/b.png (9 MiB): too large",
		);
		expect(sentFiles({ files }, result).map((f) => f.delivered)).toEqual([true, false]);
	});

	test("a failure whose lines cannot be read still does not look delivered", () => {
		const result = ok("1 file could NOT be delivered to the user:\n  something new");
		expect(sentFiles({ files: ["/tmp/a.png"] }, result)).toEqual([{ path: "/tmp/a.png", delivered: false }]);
	});

	test("input that is not a list of paths", () => {
		expect(sentFiles({}, ok(""))).toEqual([]);
		expect(sentFiles({ files: "/tmp/a.png" }, ok(""))).toEqual([]);
		expect(sentFiles({ files: [{ file_uuid: "x" }] }, ok(""))).toEqual([]);
	});
});

test("only Claude Code's own tool is read, by name", () => {
	expect(isSendFileCall("SendUserFile")).toBe(true);
	expect(isSendFileCall("send_file")).toBe(false);
	expect(isSendFileCall(undefined)).toBe(false);
});

test("the row names the files and the caption is left to the card", () => {
	const input = { files: ["/tmp/a.mp4", "docs/b.pdf"], caption: " two files ", status: "normal" };
	expect(sentSummary(input)).toBe("a.mp4, b.pdf");
	expect(sentCaption(input)).toBe("two files");
	expect(sentCaption({})).toBe("");
});
