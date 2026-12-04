import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { markdownPlugins } from "./markdown-plugins";

const render = (src: string) =>
	renderToStaticMarkup(
		createElement(ReactMarkdown, { remarkPlugins: markdownPlugins }, src),
	);

describe("markdownPlugins", () => {
	it("closes bold after full-width punctuation followed by kana", () => {
		expect(render("**新しい流れ「4. スペースを整理する」**を足しました")).toBe(
			"<p><strong>新しい流れ「4. スペースを整理する」</strong>を足しました</p>",
		);
	});

	it("closes bold after a full-width period", () => {
		expect(render("**付けました。**開くと")).toBe(
			"<p><strong>付けました。</strong>開くと</p>",
		);
	});

	it("leaves ASCII emphasis as CommonMark has it", () => {
		expect(render("**a** b and **c**d")).toBe(
			"<p><strong>a</strong> b and <strong>c</strong>d</p>",
		);
	});
});
