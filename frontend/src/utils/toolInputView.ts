import { languageForPath } from "./codeHighlight";

/**
 * A tool call's input as a reader wants it, not as the transcript stores it.
 *
 * The input is JSON, and printing it as JSON puts a forty-line shell script or
 * a whole file on one line with every newline written as `\n` - the part worth
 * reading is the part made unreadable. Each field becomes a short line, a
 * block with its real line breaks, or (for an edit) the text removed and the
 * text put in its place.
 */
export type ToolInputField =
	| { kind: "line"; key: string; value: string }
	| { kind: "block"; key: string; text: string; language: string | null }
	| { kind: "diff"; key: string; removed: string; added: string };

/** Fields whose string is a shell command. Codex calls it `cmd`. */
const SHELL_KEYS = new Set(["command", "cmd"]);

/** Fields whose string is the body of the file the call names. */
const CONTENT_KEYS = new Set(["content", "contents", "new_source"]);

/** The before/after pairs edit tools use; each agent spells them its own way. */
const EDIT_PAIRS: [string, string][] = [
	["old_string", "new_string"],
	["oldString", "newString"],
	["old_text", "new_text"],
	["oldText", "newText"],
];

/** Past this a string is a block even without a line break. */
const LINE_MAX = 80;

/** Fields naming the file a call acts on: always one line, and first. */
const PATH_KEYS = ["file_path", "filePath", "path", "notebook_path"];

function filePathOf(input: Record<string, unknown>): string | undefined {
	for (const key of PATH_KEYS) {
		const value = input[key];
		if (typeof value === "string") return value;
	}
	return undefined;
}

/**
 * A command given as argv. `["bash", "-lc", script]` is a script wrapped for
 * exec, and the script is what was meant; anything else reads as typed.
 */
function argvToShell(argv: string[]): string {
	if (argv.length === 3 && /^-\w*c$/.test(argv[1])) return argv[2];
	return argv.join(" ");
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/**
 * Strips the indentation both sides share. An edit deep in a component is
 * mostly leading tabs, and on a phone those push every line into a wrap.
 */
export function dedentPair(removed: string, added: string): { removed: string; added: string } {
	const lines = [...removed.split("\n"), ...added.split("\n")].filter((l) => l.trim());
	if (lines.length === 0) return { removed, added };
	let prefix = lines[0].match(/^[\t ]*/)?.[0] ?? "";
	for (const line of lines) {
		while (prefix && !line.startsWith(prefix)) prefix = prefix.slice(0, -1);
	}
	if (!prefix) return { removed, added };
	const strip = (text: string) =>
		text
			.split("\n")
			.map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l.trimStart()))
			.join("\n");
	return { removed: strip(removed), added: strip(added) };
}

function editOf(value: unknown): { removed: string; added: string } | null {
	if (!value || typeof value !== "object") return null;
	const record = value as Record<string, unknown>;
	for (const [before, after] of EDIT_PAIRS) {
		if (typeof record[before] === "string" && typeof record[after] === "string") {
			return dedentPair(record[before] as string, record[after] as string);
		}
	}
	return null;
}

/**
 * @param summary the line already shown in the card's header; a field that
 * only repeats it (Bash's `description`) is left out.
 */
export function toolInputFields(
	input: Record<string, unknown>,
	summary = "",
): ToolInputField[] {
	const fields: ToolInputField[] = [];
	const path = filePathOf(input);
	const consumed = new Set<string>();

	const edit = editOf(input);
	if (edit) {
		for (const pair of EDIT_PAIRS) {
			if (pair[0] in input) {
				consumed.add(pair[0]);
				consumed.add(pair[1]);
			}
		}
	}

	for (const key of PATH_KEYS) {
		const value = input[key];
		if (typeof value !== "string") continue;
		fields.push({ kind: "line", key, value });
		consumed.add(key);
	}

	for (const [key, value] of Object.entries(input)) {
		if (consumed.has(key)) continue;
		// An unset flag (`replace_all: false`) is the default restated.
		if (value === undefined || value === null || value === false) continue;

		// Only when the header shows all of it; a description cut short there
		// is still worth reading whole.
		if (key === "description" && typeof value === "string" && value.trim() === summary) {
			continue;
		}

		if (SHELL_KEYS.has(key) && (typeof value === "string" || isStringArray(value))) {
			const text = typeof value === "string" ? value : argvToShell(value);
			fields.push({ kind: "block", key, text, language: "bash" });
			continue;
		}

		// MultiEdit: a list of edits against one file.
		if (key === "edits" && Array.isArray(value)) {
			const edits = value.map(editOf);
			if (edits.length > 0 && edits.every((e) => e !== null)) {
				for (const e of edits) if (e) fields.push({ kind: "diff", key, ...e });
				continue;
			}
		}

		if (typeof value === "string") {
			if (CONTENT_KEYS.has(key)) {
				fields.push({ kind: "block", key, text: value, language: languageForPath(path) });
			} else if (value.includes("\n") || value.length > LINE_MAX) {
				fields.push({ kind: "block", key, text: value, language: null });
			} else {
				fields.push({ kind: "line", key, value });
			}
			continue;
		}

		if (typeof value === "number" || typeof value === "boolean") {
			fields.push({ kind: "line", key, value: String(value) });
			continue;
		}

		fields.push({
			kind: "block",
			key,
			text: JSON.stringify(value, null, 2),
			language: "json",
		});
	}

	// The edit sits after the path it applies to, wherever the agent put it.
	if (edit) {
		const at = fields.findIndex((f) => f.kind !== "line");
		const field: ToolInputField = { kind: "diff", key: "edit", ...edit };
		if (at === -1) fields.push(field);
		else fields.splice(at, 0, field);
	}

	return fields;
}
