import type { ToolResultInfo } from "../../../shared/types";

/**
 * Claude Code's `SendUserFile`: files the agent hands to the person.
 *
 * The call names them as the agent typed them, relative paths included; the
 * result names each by its absolute path under a heading that says how it went:
 *
 *     1 file delivered to user.
 *       /home/me/p/out.mp4 → file_uuid: 44f6dfbd-…
 *     1 file could NOT be delivered to the user:
 *       /home/me/p/b.png (0.3 MiB): upload failed: server returned 403
 *
 * A failed upload is not flagged as an error, so the heading is what says it.
 */
export function isSendFileCall(name: string | undefined): boolean {
	return name === "SendUserFile";
}

export interface SentFile {
	/** Absolute, unless nothing said what it is relative to. */
	path: string;
	delivered: boolean;
}

const UPLOADED = /^(.*) → /;
const FAILED = /^(.*?) \([\d.]+ ?[KMGT]?i?B\): /;

/** The files as the result lists them, and whether any heading reports a failure. */
function listedFiles(output: string): { listed: SentFile[]; anyFailed: boolean } {
	const listed: SentFile[] = [];
	let anyFailed = false;
	let delivered = true;
	for (const line of output.split("\n")) {
		if (/^\S/.test(line)) {
			delivered = !/\bNOT\b/.test(line);
			if (!delivered) anyFailed = true;
			continue;
		}
		const entry = line.trim();
		if (!entry.startsWith("/")) continue;
		const path = (UPLOADED.exec(entry) ?? FAILED.exec(entry))?.[1];
		if (!path) continue;
		// Delivered to some viewers and not to others: it is listed under both.
		const seen = listed.find((f) => f.path === path);
		if (seen) seen.delivered &&= delivered;
		else listed.push({ path, delivered });
	}
	return { listed, anyFailed };
}

function resolvePath(path: string, cwd: string | undefined): string {
	if (path.startsWith("/") || !cwd?.startsWith("/")) return path;
	const parts = cwd.split("/").filter(Boolean);
	for (const seg of path.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") parts.pop();
		else parts.push(seg);
	}
	return `/${parts.join("/")}`;
}

function inputPaths(input: Record<string, unknown>): string[] {
	if (!Array.isArray(input.files)) return [];
	return input.files.filter((f): f is string => typeof f === "string" && f.length > 0);
}

/**
 * The files a call sent, or none while it runs and when it was refused: until
 * the result says otherwise, nothing has reached the person.
 */
export function sentFiles(
	input: Record<string, unknown>,
	result: Pick<ToolResultInfo, "output" | "isError"> | undefined,
	cwd?: string,
): SentFile[] {
	if (!result || result.isError) return [];
	const paths = inputPaths(input);
	const { listed, anyFailed } = listedFiles(result.output);
	if (listed.length >= paths.length) return listed;
	return paths.map((raw) => {
		const path = resolvePath(raw, cwd);
		return listed.find((f) => f.path === path) ?? { path, delivered: !anyFailed };
	});
}

export function sentCaption(input: Record<string, unknown>): string {
	return typeof input.caption === "string" ? input.caption.trim() : "";
}

/** The row's own line: which files, since the caption sits beside them below. */
export function sentSummary(input: Record<string, unknown>): string {
	return inputPaths(input)
		.map((p) => p.split("/").pop() || p)
		.join(", ");
}
