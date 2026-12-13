import "katex/dist/katex.min.css";
import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { markdownPlugins } from "../utils/markdown-plugins";

/**
 * The markdown renderer for a message that actually contains math.
 *
 * Its own chunk on purpose: KaTeX and its stylesheet are about a third of what
 * the rest of the app weighs, the service worker precaches every chunk it is
 * told about, and this page is served to phones over a tailnet. A transcript
 * with no math must not pay for one that has some, so `ConversationViewer`
 * loads this only when `prepareMath` has found something.
 */
export default function MathMarkdown({
	content,
	components,
	urlTransform,
}: {
	content: string;
	components: Components;
	urlTransform?: UrlTransform;
}) {
	return (
		<ReactMarkdown
			remarkPlugins={[...markdownPlugins, remarkMath]}
			rehypePlugins={[rehypeKatex]}
			components={components}
			urlTransform={urlTransform}
		>
			{content}
		</ReactMarkdown>
	);
}
