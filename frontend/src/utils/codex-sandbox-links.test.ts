import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationAgentContext, ConversationCwdContext, Markdown } from "../components/ConversationViewer";
import {
	codexFilePath,
	codexUrlTransform,
	parentDir,
	rawFileUrl,
	relativeFilePath,
	sandboxPath,
} from "./codex-sandbox-links";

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

describe("relativeFilePath", () => {
	const cwd = "/home/u/repos/christmas-2026";

	it("resolves a path against the conversation's directory", () => {
		expect(relativeFilePath("storyboard/v2/02.png", cwd)).toBe("/home/u/repos/christmas-2026/storyboard/v2/02.png");
		expect(relativeFilePath("./out.pdf", `${cwd}/`)).toBe("/home/u/repos/christmas-2026/out.pdf");
		expect(relativeFilePath("../shared/a.png", cwd)).toBe("/home/u/repos/shared/a.png");
	});

	it("decodes escapes and drops a fragment or query", () => {
		expect(relativeFilePath("%E7%B5%B5/a%20b.png", cwd)).toBe("/home/u/repos/christmas-2026/絵/a b.png");
		expect(relativeFilePath("notes.md#scene-2", cwd)).toBe("/home/u/repos/christmas-2026/notes.md");
	});

	it("is null for anything that is not a relative path, or without a directory", () => {
		expect(relativeFilePath("/spaces/habits/", cwd)).toBeNull();
		expect(relativeFilePath("https://example.com/a.png", cwd)).toBeNull();
		expect(relativeFilePath("mailto:a@example.com", cwd)).toBeNull();
		expect(relativeFilePath("sandbox:/tmp/a.png", cwd)).toBeNull();
		expect(relativeFilePath("#top", cwd)).toBeNull();
		expect(relativeFilePath("~/a.png", cwd)).toBeNull();
		expect(relativeFilePath("a.png", undefined)).toBeNull();
		expect(relativeFilePath("a.png", "relative/dir")).toBeNull();
	});
});

describe("codexFilePath", () => {
	it("reads a sandbox link first, then a relative one", () => {
		expect(codexFilePath("sandbox:/tmp/a.png", "/w")).toBe("/tmp/a.png");
		expect(codexFilePath("a.png", "/w")).toBe("/w/a.png");
		expect(codexFilePath("/spaces/x/", "/w")).toBeNull();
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
	const render = (agent: string | undefined, src: string, cwd?: string) =>
		renderToStaticMarkup(
			createElement(
				ConversationAgentContext.Provider,
				{ value: agent },
				createElement(
					ConversationCwdContext.Provider,
					{ value: cwd },
					createElement(Markdown, { content: src }),
				),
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

	it("turns a Codex relative link into a link to the file in its directory", () => {
		const html = render("codex", "[絵コンテPDF](storyboard/v2/storyboard.pdf)", "/home/u/xmas");
		expect(html).toContain('href="/api/files/raw?path=%2Fhome%2Fu%2Fxmas%2Fstoryboard%2Fv2%2Fstoryboard.pdf"');
		expect(html).toContain('title="/home/u/xmas/storyboard/v2/storyboard.pdf"');
	});

	it("shows a Codex relative image as a link to it until its bytes arrive", () => {
		const html = render("codex", "![夜景](storyboard/v2/02.png)", "/home/u/xmas");
		expect(html).toContain('href="/api/files/raw?path=%2Fhome%2Fu%2Fxmas%2Fstoryboard%2Fv2%2F02.png"');
		expect(html).toContain(">夜景</a>");
	});

	it("leaves a Codex relative link alone when the directory is unknown", () => {
		const md = "[x](storyboard/a.pdf)";
		expect(render("codex", md)).toBe(render("claude", md));
	});

	it("leaves another agent's relative links exactly as before", () => {
		const md = "[x](storyboard/a.pdf) ![y](storyboard/b.png)";
		expect(render("claude", md, "/home/u/xmas")).toBe(render("claude", md));
	});
});
