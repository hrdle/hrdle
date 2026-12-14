import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The bytes have arrived: what a link is drawn as once the fetch succeeds. The
// unfetched and failed states are the plain link, covered in
// codex-sandbox-links.test.ts. A module mock outlives this file in bun's one
// process, so it hands back to the real hook outside this file's tests.
const realHook = (await import("../hooks/useAuthBlobUrl")).useAuthBlobUrl;
let loaded = false;
mock.module("../hooks/useAuthBlobUrl", () => ({
	useAuthBlobUrl: (url: string | null | undefined, timeoutMs?: number) =>
		loaded ? (url ? `blob:${url}` : null) : realHook(url, timeoutMs),
}));
beforeAll(() => {
	loaded = true;
});
afterAll(() => {
	loaded = false;
});

const { ConversationAgentContext, ConversationCwdContext, Markdown } = await import("../components/ConversationViewer");

const render = (agent: string | undefined, md: string, cwd?: string) =>
	renderToStaticMarkup(
		createElement(
			ConversationAgentContext.Provider,
			{ value: agent },
			createElement(
				ConversationCwdContext.Provider,
				{ value: cwd },
				createElement(Markdown, { content: md }),
			),
		),
	);

describe("Codex sandbox image links as thumbnails", () => {
	it("draws a linked image in place of the link", () => {
		const html = render("codex", "画像（[sandbox:/tmp/brush/01-post.png](sandbox:/tmp/brush/01-post.png)）");
		expect(html).toContain('src="blob:/api/files/raw?path=%2Ftmp%2Fbrush%2F01-post.png"');
		expect(html).toContain('alt="sandbox:/tmp/brush/01-post.png"');
		expect(html).toContain("max-h-32");
		expect(html).not.toContain("<a ");
	});

	it("keeps the thumbnail inside a table cell", () => {
		const md = [
			"| item | before/after |",
			"| --- | --- |",
			"| load | 画像（[sandbox:/tmp/brush/03-load.png](sandbox:/tmp/brush/03-load.png)） |",
		].join("\n");
		const html = render("codex", md);
		expect(html).toMatch(/<td[^>]*>画像（<img [^>]*src="blob:\/api\/files\/raw\?path=%2Ftmp%2Fbrush%2F03-load\.png"/);
	});

	it("uses the link text as the image's alt", () => {
		expect(render("codex", "[before](sandbox:/tmp/a.JPG)")).toContain('alt="before"');
	});

	it("leaves a link to a file that is not an image a link", () => {
		const html = render("codex", "[report](sandbox:/tmp/report.md)");
		expect(html).toContain('href="/api/files/raw?path=%2Ftmp%2Freport.md"');
		expect(html).not.toContain("<img");
	});

	it("does not draw another agent's links as images", () => {
		const md = "[x](sandbox:/tmp/x.png) ![y](/tmp/y.png)";
		expect(render("claude", md)).not.toContain("blob:");
		expect(render(undefined, md)).toBe(render("claude", md));
	});

	it("draws an image Codex embedded from a file as the same thumbnail", () => {
		const html = render("codex", "![before](sandbox:/tmp/brush/01-post.png)");
		expect(html).toContain('src="blob:/api/files/raw?path=%2Ftmp%2Fbrush%2F01-post.png"');
		expect(html).toContain('alt="before"');
		expect(html).toContain("max-h-32");
	});

	it("resolves a relative image against the conversation's directory", () => {
		const html = render("codex", "![サンタのそりから眺める夜景](storyboard/v2/02.png)", "/home/u/repos/christmas-2026");
		expect(html).toContain(
			'src="blob:/api/files/raw?path=%2Fhome%2Fu%2Frepos%2Fchristmas-2026%2Fstoryboard%2Fv2%2F02.png"',
		);
		expect(html).toContain('alt="サンタのそりから眺める夜景"');
	});

	it("keeps a relative link to a file that is not an image a link", () => {
		const html = render("codex", "[改訂版の絵コンテPDFを開く](storyboard/v2/storyboard.pdf)", "/home/u/repos/christmas-2026");
		expect(html).toContain('href="/api/files/raw?path=%2Fhome%2Fu%2Frepos%2Fchristmas-2026%2Fstoryboard%2Fv2%2Fstoryboard.pdf"');
		expect(html).not.toContain("<img");
	});

	it("does not resolve another agent's relative images", () => {
		const md = "![x](storyboard/v2/02.png)";
		const html = render("claude", md, "/home/u/repos/christmas-2026");
		expect(html).toContain('src="storyboard/v2/02.png"');
		expect(html).not.toContain("blob:");
	});
});
