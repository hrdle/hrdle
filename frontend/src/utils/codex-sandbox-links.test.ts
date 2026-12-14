import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationAgentContext, Markdown } from "../components/ConversationViewer";
import { codexUrlTransform, parentDir, rawFileUrl, sandboxPath } from "./codex-sandbox-links";

describe("sandboxPath", () => {
	it("reads the absolute path after the scheme", () => {
		expect(sandboxPath("sandbox:/tmp/brush/01-post.png")).toBe("/tmp/brush/01-post.png");
	});

	it("decodes percent escapes and keeps a lone percent", () => {
		expect(sandboxPath("sandbox:/tmp/a%20b/%E7%94%BB%E5%83%8F.png")).toBe("/tmp/a b/画像.png");
		expect(sandboxPath("sandbox:/tmp/100%.txt")).toBe("/tmp/100%.txt");
	});

	it("is null for anything that is not a sandbox path", () => {
		expect(sandboxPath("/tmp/x.png")).toBeNull();
		expect(sandboxPath("https://example.com/x.png")).toBeNull();
		expect(sandboxPath("sandbox:relative.png")).toBeNull();
		expect(sandboxPath("sandbox://host/x.png")).toBeNull();
		expect(sandboxPath(undefined)).toBeNull();
	});
});

describe("codexUrlTransform", () => {
	it("lets a sandbox link through and still drops unsafe schemes", () => {
		expect(codexUrlTransform("sandbox:/tmp/x.png")).toBe("sandbox:/tmp/x.png");
		expect(codexUrlTransform("javascript:alert(1)")).toBe("");
		expect(codexUrlTransform("https://example.com/")).toBe("https://example.com/");
	});
});

describe("rawFileUrl / parentDir", () => {
	it("addresses this server or a peer", () => {
		expect(rawFileUrl("/tmp/a b.png")).toBe("/api/files/raw?path=%2Ftmp%2Fa%20b.png");
		expect(rawFileUrl("/tmp/x", "local")).toBe("/api/files/raw?path=%2Ftmp%2Fx");
		expect(rawFileUrl("/tmp/x", "p1")).toBe("/api/peers/p1/files/raw?path=%2Ftmp%2Fx");
	});

	it("takes the directory holding a file", () => {
		expect(parentDir("/tmp/brush/01-post.png")).toBe("/tmp/brush");
		expect(parentDir("/x.txt")).toBe("/");
	});
});

describe("Markdown with sandbox links", () => {
	const render = (agent: string | undefined, src: string) =>
		renderToStaticMarkup(
			createElement(
				ConversationAgentContext.Provider,
				{ value: agent },
				createElement(Markdown, { content: src }),
			),
		);

	it("turns a Codex sandbox link into a link to the local file", () => {
		const html = render("codex", "画像（[sandbox:/tmp/brush/01-post.png](sandbox:/tmp/brush/01-post.png)）");
		expect(html).toContain('href="/api/files/raw?path=%2Ftmp%2Fbrush%2F01-post.png"');
		expect(html).toContain('title="/tmp/brush/01-post.png"');
	});

	it("shows a Codex sandbox image as a link to it until its bytes arrive", () => {
		const html = render("codex", "![before](sandbox:/tmp/brush/01-post.png)");
		expect(html).toContain('href="/api/files/raw?path=%2Ftmp%2Fbrush%2F01-post.png"');
		expect(html).toContain(">before</a>");
	});

	it("leaves another agent's links exactly as before", () => {
		const md = "[x](sandbox:/tmp/x.png) [y](/spaces/habits/)";
		const before = renderToStaticMarkup(createElement(Markdown, { content: md }));
		expect(render("claude", md)).toBe(before);
		expect(before).toContain('href=""');
		expect(before).toContain('href="/spaces/habits/"');
	});

	it("keeps a Codex root-relative link an app link", () => {
		expect(render("codex", "[y](/spaces/habits/)")).toBe(render("claude", "[y](/spaces/habits/)"));
	});
});
