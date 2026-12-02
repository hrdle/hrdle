import { describe, expect, test } from "bun:test";
import { dedentPair, toolInputFields } from "./toolInputView";

describe("toolInputFields", () => {
	test("a Bash command keeps its line breaks and drops the description the header shows", () => {
		const fields = toolInputFields(
			{ command: "cd x && python3 - <<'EOF'\nprint(1)\nEOF", description: "Run it" },
			"Run it",
		);
		expect(fields).toEqual([
			{ kind: "block", key: "command", text: "cd x && python3 - <<'EOF'\nprint(1)\nEOF", language: "bash" },
		]);
	});

	test("a description the header cut short is kept", () => {
		const long = "x".repeat(70);
		const fields = toolInputFields({ command: "ls", description: long }, `${"x".repeat(60)}…`);
		expect(fields.map((f) => f.key)).toEqual(["command", "description"]);
	});

	test("a Codex argv command shows the script it wraps", () => {
		const [field] = toolInputFields({ command: ["bash", "-lc", "git status\ngit log"] });
		expect(field).toEqual({ kind: "block", key: "command", text: "git status\ngit log", language: "bash" });
	});

	test("an edit is the text removed and the text added, after the path", () => {
		const fields = toolInputFields({
			old_string: "a\nb",
			file_path: "/r/x.ts",
			new_string: "a\nc",
			replace_all: false,
		});
		expect(fields).toEqual([
			{ kind: "line", key: "file_path", value: "/r/x.ts" },
			{ kind: "diff", key: "edit", removed: "a\nb", added: "a\nc" },
		]);
	});

	test("a long path is still one line, ahead of the edit", () => {
		const path = `/home/me/${"deep/".repeat(20)}x.ts`;
		const fields = toolInputFields({ replace_all: true, old_string: "a", new_string: "b", file_path: path });
		expect(fields.map((f) => [f.kind, f.key])).toEqual([
			["line", "file_path"],
			["line", "replace_all"],
			["diff", "edit"],
		]);
	});

	test("OpenCode's camelCase edit is read the same way", () => {
		const fields = toolInputFields({ filePath: "/r/x.ts", oldString: "a", newString: "b" });
		expect(fields[1]).toEqual({ kind: "diff", key: "edit", removed: "a", added: "b" });
	});

	test("MultiEdit's list becomes one diff per edit", () => {
		const fields = toolInputFields({
			file_path: "/r/x.ts",
			edits: [
				{ old_string: "a", new_string: "b" },
				{ old_string: "c", new_string: "d" },
			],
		});
		expect(fields.filter((f) => f.kind === "diff")).toHaveLength(2);
	});

	test("a Write's content is highlighted as the file it goes into", () => {
		const fields = toolInputFields({ file_path: "/r/a.py", content: "def f():\n  pass" });
		expect(fields[1]).toEqual({ kind: "block", key: "content", text: "def f():\n  pass", language: "python" });
	});

	test("short scalars are lines, long or multi-line strings are blocks, objects stay JSON", () => {
		const fields = toolInputFields({
			pattern: "foo",
			limit: 5,
			prompt: "line one\nline two",
			options: { a: 1 },
		});
		expect(fields.map((f) => f.kind)).toEqual(["line", "line", "block", "block"]);
		expect(fields[3]).toMatchObject({ language: "json" });
	});

	test("an edit loses the indentation both sides share, and keeps the rest", () => {
		expect(dedentPair("\t\t\tif (a) {\n\t\t\t\tb();\n\t\t\t}", "\t\t\tc();")).toEqual({
			removed: "if (a) {\n\tb();\n}",
			added: "c();",
		});
	});

	test("an edit with nothing in common is left as it was", () => {
		expect(dedentPair("\ta", "b")).toEqual({ removed: "\ta", added: "b" });
	});
});
