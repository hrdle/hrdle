import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationAgentContext, ConversationCwdContext, Markdown } from "../components/ConversationViewer";
import { antigravityFilePath } from "./antigravity-file-links";
import { rawFileUrl } from "./codex-sandbox-links";

describe("antigravityFilePath", () => {
	it("reads the path of a file URL, without the lines it points at", () => {
		expect(antigravityFilePath("file:///w/a.py", null)).toBe("/w/a.py");
		expect(antigravityFilePath("file:///w/a.py#L10-L20", null)).toBe("/w/a.py");
		expect(antigravityFilePath("file:///w/a.py#L7", null)).toBe("/w/a.py");
	});

	it("decodes escapes, and keeps a name that holds the characters themselves", () => {
		expect(antigravityFilePath("file:///w/a%20b/%E7%94%BB%23.md", null)).toBe("/w/a b/画#.md");
		expect(antigravityFilePath("file:///w/100%.txt", null)).toBe("/w/100%.txt");
		expect(antigravityFilePath("file:///w/c#notes.md", null)).toBe("/w/c#notes.md");
	});

	it("takes a relative link from the conversation's directory", () => {
		expect(antigravityFilePath("src/a.py", "/w")).toBe("/w/src/a.py");
	});

	it("is null for what is not a file here", () => {
		expect(antigravityFilePath("https://example.com/a", "/w")).toBeNull();
		expect(antigravityFilePath("file://host/share/a", "/w")).toBeNull();
		expect(antigravityFilePath("/spaces/x/", "/w")).toBeNull();
	});
});

describe("a file link in the chat", () => {
	const html = (agent: "antigravity" | "claude", content: string) =>
		renderToStaticMarkup(
			createElement(
				ConversationAgentContext.Provider,
				{ value: agent },
				createElement(ConversationCwdContext.Provider, { value: "/w" }, createElement(Markdown, { content })),
			),
		);

	it("opens the file for Antigravity, and is left alone for another agent", () => {
		const href = `href="${rawFileUrl("/w/a.py")}"`;
		expect(html("antigravity", "[a.py](file:///w/a.py#L1-L2)")).toContain(href);
		expect(html("claude", "[a.py](file:///w/a.py#L1-L2)")).not.toContain(href);
	});

	it("leaves a web link a web link", () => {
		expect(html("antigravity", "[x](https://example.com/)")).toContain('href="https://example.com/"');
	});
});
