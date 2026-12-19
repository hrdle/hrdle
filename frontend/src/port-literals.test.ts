import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "bun:test";
import { IDENTITY } from "../../shared/identity";

/**
 * A port the user is told about comes from `IDENTITY.defaultPort`, never a
 * number in the text. Written as a literal it keeps reading as right after the
 * port moves: the peer screen went on telling people to type 5923 for a
 * server listening on 5924, and nothing failed.
 *
 * Checked: the default port, the one below it (the port before the move) and
 * the two above it (discovery and the spaces port are composed from it).
 */

const SRC_DIR = import.meta.dir;
const PORTS = [-1, 0, 1, 2].map((d) => IDENTITY.defaultPort + d);
const LITERAL = new RegExp(`(?<![\\w.])(${PORTS.join("|")})(?!\\w|\\.\\d)`);

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(path);
		if (/\.test\.tsx?$/.test(entry.name)) return [];
		return /\.(tsx?|json)$/.test(entry.name) ? [path] : [];
	});
}

test("no port of this server is written as a number in the frontend", () => {
	const found = sourceFiles(SRC_DIR).flatMap((file) =>
		readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, i) =>
				LITERAL.test(line) ? [`${relative(SRC_DIR, file)}:${i + 1}: ${line.trim()}`] : [],
			),
	);
	expect(found).toEqual([]);
});
