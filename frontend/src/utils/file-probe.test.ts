import { describe, expect, test } from "bun:test";
import { mediaUrl, probeResult } from "./file-probe";
import { formatFileSize } from "./format";

describe("probeResult", () => {
	test("a served byte is a file, with its whole size", () => {
		expect(probeResult(206, "bytes 0-0/3041179")).toEqual({ state: "ready", size: 3041179 });
		expect(probeResult(200, null)).toEqual({ state: "ready", size: null });
		expect(probeResult(416, "bytes */0")).toEqual({ state: "ready", size: 0 });
	});

	test("gone and not readable are one answer", () => {
		for (const status of [400, 403, 404]) expect(probeResult(status, null)).toEqual({ state: "missing" });
	});

	test("a server that could not answer says nothing about the file", () => {
		for (const status of [401, 500, 502, 503]) expect(probeResult(status, null)).toEqual({ state: "unreachable" });
	});
});

test("without a login the element reads the file's own URL", async () => {
	expect(await mediaUrl("/api/files/raw?path=%2Fa.mp4", false)).toBe("/api/files/raw?path=%2Fa.mp4");
});

test("formatFileSize", () => {
	expect(formatFileSize(null)).toBe("");
	expect(formatFileSize(0)).toBe("0 B");
	expect(formatFileSize(56923)).toBe("56 KB");
	expect(formatFileSize(3041179)).toBe("2.9 MB");
});
