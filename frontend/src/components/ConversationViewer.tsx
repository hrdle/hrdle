/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: tap-to-zoom images */
import { SpacePreviewCard } from "./spaces/SpacePreviewCard";
import { ImageLightbox } from "./ImageLightbox";
import { remotePeerId, spaceLinksIn } from "../utils/spaces";
import { usePeers } from "../hooks/usePeers";
import { useTheme } from "../hooks/useTheme";
import { defaultRangeExtractor, type Range, useVirtualizer } from "@tanstack/react-virtual";
import {
	ArrowDown,
	Bell,
	Bot,
	Brain,
	Check,
	ChevronLeft,
	ChevronRight,
	Circle,
	CircleDot,
	Copy,
	FileText,
	Globe,
	ListTodo,
	Paperclip,
	Pencil,
	Search,
	Terminal,
	TriangleAlert,
	Wrench,
} from "lucide-react";
import {
	type CSSProperties,
	createContext,
	Fragment,
	lazy,
	memo,
	Suspense,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../utils/clipboard";
import { CARD_LANGUAGE } from "../utils/html-card";
import { HtmlCard } from "./chat/HtmlCard";
import { KeepMountedContext, SentFiles } from "./chat/SentFiles";
import { isSendFileCall, sentCaption, sentFiles, sentSummary } from "../utils/sent-files";
import { openLightbox, zoomHandlers } from "../utils/zoom-handlers";
import ReactMarkdown, { type Components } from "react-markdown";
import { useAuthBlobUrl } from "../hooks/useAuthBlobUrl";
import { authFetch } from "../services/api";
import { antigravityFilePath, antigravityUrlTransform } from "../utils/antigravity-file-links";
import {
	codexUrlTransform,
	rawFileUrl,
	requestOpenFile,
	codexFilePath,
} from "../utils/codex-sandbox-links";
import { isImageFile } from "./files/file-types";
import type {
	ConversationMessage,
	ToolResultImage,
	ToolResultInfo,
	ToolUseInfo,
} from "../../../shared/types";
import { readImagePreview, toolImageSrc } from "../utils/tool-image-src";
import { withoutImagePlaceholders } from "../utils/image-placeholders";
import { markdownPlugins } from "../utils/markdown-plugins";
import { prepareMath } from "../utils/math-content";
import { TMP_PATHS } from "../../../shared/identity";
import { agentBadge } from "../utils/agentDisplay";
import { evenAiUtterance } from "../utils/even-ai";
import { handleExternalLinkClick, type LinkOwner, ownedHref, peerOrigin } from "../utils/link-menu";
import { workspaceIdFromUrl } from "../utils/workspace-link";
import { WorkspaceGroupsProvider, WorkspaceLinkChip } from "./WorkspaceLinkChip";
import {
	chatFontStyle,
	useChatFontSize,
	usePinchFontSize,
} from "../hooks/useChatFontSize";
import {
	highlightToHtml,
	languageForOutput,
	languageFromClassName,
} from "../utils/codeHighlight";
import { getToolSummary } from "../utils/toolSummary";
import {
	type EdgeState,
	afterReaderResize,
	afterScroll,
	watchingVideo,
	withKept,
} from "../utils/chat-follow";
import { ansiSegments } from "../utils/ansi-segments";
import { type ToolInputField, toolInputFields } from "../utils/toolInputView";
import {
	type ClarifyOutcome,
	type ClarifyQuestion,
	isClarifyCall,
	parseClarifyInput,
	parseClarifyResult,
} from "../utils/clarify";

const API_BASE = import.meta.env.VITE_API_URL || "";

// Conversation font size (shared across all sessions)
/**
 * Space kept under the last message.
 *
 * Without it the transcript ends flush against the bottom edge, where a phone
 * puts its home indicator and the app puts its session bar: the last line was
 * there, and unreachable, because there was nothing left to scroll.
 *
 * It covers a second thing, measured on the way in. The virtualizer's
 * `getTotalSize()` runs a steady ~45px short of what the rows actually render
 * to, so the tail of the final message hung below the sized container and was
 * clipped. This space absorbs that too.
 */
const CV_BOTTOM_SPACE = 128;

// Convert [Image: source: <imagesDir>/xxx.png] into an actual image.
//
// The directory is identity's — spelled out, it stops matching the
// moment the name changes and every screenshot in the conversation degrades
// into its own raw path. Transcripts written under the old name keep the old
// path forever, but the files they point at live in the previous install's
// /tmp and this server does not serve them, so matching those too would
// trade raw text for a broken image.
const IMAGE_REF_PATTERN = new RegExp(
	`\\[Image: source: ${TMP_PATHS.imagesDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\/([^\\]]+)\\]`,
	"g",
);

function processImageReferences(content: string): string {
	return content.replace(
		IMAGE_REF_PATTERN,
		(_, filename) => `![Screenshot](${API_BASE}/api/images/${filename})`,
	);
}

/**
 * The peer the conversation is on, unset for this server. A tool image named
 * by `filename` lives in that server's `/api/images`, through this server's
 * relay, and a root-relative link the agent wrote (`/spaces/x/`,
 * `/?workspace=w1`) points into that server.
 */
const ConversationPeerContext = createContext<LinkOwner | undefined>(undefined);

/**
 * The agent whose conversation this is, for the renderers only one agent
 * needs. Exported for the test; the viewer provides it from its `agent` prop.
 */
export const ConversationAgentContext = createContext<string | undefined>(undefined);

/**
 * The directory the conversation ran in, which Codex writes its file links
 * relative to. Exported for the test; the viewer provides it from `workingDir`.
 */
export const ConversationCwdContext = createContext<string | undefined>(undefined);

function ChatLink({ href, children }: { href?: string; children?: React.ReactNode }) {
	const owner = useContext(ConversationPeerContext);
	// No location when the transcript is rendered to a string (the tests): no app to open a workspace in either.
	const origin = owner?.origin || globalThis.location?.origin;
	const workspaceId = href && origin ? workspaceIdFromUrl(href, origin) : null;
	if (workspaceId) {
		return (
			<WorkspaceLinkChip
				workspaceId={workspaceId}
				peerId={owner?.peerId}
				href={ownedHref(href, owner)}
				onClick={(e) => handleExternalLinkClick(e, owner)}
			>
				{children}
			</WorkspaceLinkChip>
		);
	}
	return (
		<a
			href={ownedHref(href, owner)}
			className="text-cv-accent underline underline-offset-2"
			target="_blank"
			rel="noopener noreferrer"
			onClick={(e) => handleExternalLinkClick(e, owner)}
		>
			{children}
		</a>
	);
}


// A server older than the `summary` flag marks nothing, and Claude Code puts
// tags ahead of this sentence, so it is looked for near the start.
function isSystemSummary(content: string): boolean {
	return content
		.slice(0, 600)
		.includes(
			"This session is being continued from a previous conversation that ran out of context",
		);
}

// =============================================================================
// Markdown
// =============================================================================

/**
 * Code block with a copy button.
 *
 * The text is read back off the rendered node rather than re-derived from the
 * markdown AST: react-markdown hands `pre` its children already parsed, and
 * innerText is what the reader actually sees.
 */
function CodeBlock({ children }: { children?: React.ReactNode }) {
	const { t } = useTranslation();
	const preRef = useRef<HTMLPreElement>(null);
	const [copied, setCopied] = useState(false);

	const copy = useCallback(() => {
		// biome-ignore lint/performance/useDomNodeTextContent: textContent would copy hidden markup, not what is on screen.
		const text = preRef.current?.innerText ?? "";
		if (!text) return;
		void copyText(text).then((ok) => {
			if (!ok) return;
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1500);
		});
	}, []);

	// Wrapped, not scrolled sideways: on a phone the end of each line was out
	// of sight, and a block is as often a draft to read and paste as it is code.
	// The button is shown wherever there is no hover to reveal it.
	return (
		<div className="group relative my-3">
			<pre
				ref={preRef}
				className="cv-code whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl border border-cv-border bg-cv-surface py-3 pl-3.5 pr-11 font-mono text-[0.85em] leading-relaxed text-cv-text-secondary"
			>
				{children}
			</pre>
			<button
				type="button"
				onClick={copy}
				aria-label={copied ? t("conversation.codeCopied") : t("conversation.copyCode")}
				className="absolute right-1.5 top-1.5 rounded-md border border-cv-border bg-cv-bg/80 p-2 text-cv-text-muted transition-opacity hover:text-cv-text focus:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"
			>
				{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
			</button>
		</div>
	);
}

/**
 * A fenced block or a tool's output, coloured when we know the language.
 *
 * Falls back to a text node whenever `highlightToHtml` declines — the HTML
 * path is only ever fed output highlight.js escaped itself.
 */
function HighlightedCode({
	code,
	language,
}: {
	code: string;
	language: string | null;
}) {
	const html = useMemo(() => highlightToHtml(code, language), [code, language]);
	if (html === null) return <code>{code}</code>;
	return (
		// biome-ignore lint/security/noDangerouslySetInnerHtml: highlight.js output, which escapes its input
		<code dangerouslySetInnerHTML={{ __html: html }} />
	);
}

/** Whether a fenced block is a card to draw rather than code to show. */
function isCardBlock(children: React.ReactNode): boolean {
	const child = Array.isArray(children) ? children[0] : children;
	if (!child || typeof child !== "object" || !("props" in child)) return false;
	const className = (child.props as { className?: string }).className;
	return className?.split(/\s+/).includes(`language-${CARD_LANGUAGE}`) ?? false;
}

const markdownComponents = {
	pre: ({ children }: { children?: React.ReactNode }) =>
		isCardBlock(children) ? <>{children}</> : <CodeBlock>{children}</CodeBlock>,
	code: ({
		children,
		className,
	}: {
		children?: React.ReactNode;
		className?: string;
	}) => {
		const isBlock = className?.includes("language-");
		if (!isBlock) {
			return (
				<code className="rounded bg-cv-surface px-1.5 py-0.5 font-mono text-[0.85em] text-cv-text">
					{children}
				</code>
			);
		}
		if (className?.split(/\s+/).includes(`language-${CARD_LANGUAGE}`)) {
			return <HtmlCard html={String(children)} />;
		}
		return (
			<HighlightedCode
				code={String(children).replace(/\n$/, "")}
				language={languageFromClassName(className)}
			/>
		);
	},
	p: ({ children }: { children?: React.ReactNode }) => (
		<p className="my-3 leading-[1.7]">{children}</p>
	),
	ul: ({ children }: { children?: React.ReactNode }) => (
		<ul className="my-3 list-disc space-y-1 pl-5 leading-[1.7]">{children}</ul>
	),
	ol: ({ children }: { children?: React.ReactNode }) => (
		<ol className="my-3 list-decimal space-y-1 pl-5 leading-[1.7]">
			{children}
		</ol>
	),
	li: ({ children }: { children?: React.ReactNode }) => <li>{children}</li>,
	h1: ({ children }: { children?: React.ReactNode }) => (
		<h1 className="mb-2 mt-5 text-[1.3em] font-semibold text-cv-text">
			{children}
		</h1>
	),
	h2: ({ children }: { children?: React.ReactNode }) => (
		<h2 className="mb-2 mt-5 text-[1.15em] font-semibold text-cv-text">
			{children}
		</h2>
	),
	h3: ({ children }: { children?: React.ReactNode }) => (
		<h3 className="mb-1.5 mt-4 text-[1.05em] font-semibold text-cv-text">
			{children}
		</h3>
	),
	strong: ({ children }: { children?: React.ReactNode }) => (
		<strong className="font-semibold text-cv-text">{children}</strong>
	),
	em: ({ children }: { children?: React.ReactNode }) => (
		<em className="italic">{children}</em>
	),
	hr: () => <hr className="my-5 border-cv-border" />,
	a: ChatLink,
	blockquote: ({ children }: { children?: React.ReactNode }) => (
		<blockquote className="my-3 border-l-2 border-cv-border pl-3 text-cv-text-secondary">
			{children}
		</blockquote>
	),
	table: ({ children }: { children?: React.ReactNode }) => (
		<div className="my-3 overflow-x-auto rounded-xl border border-cv-border">
			<table className="min-w-full text-[0.9em]">{children}</table>
		</div>
	),
	th: ({ children }: { children?: React.ReactNode }) => (
		<th className="border-b border-cv-border bg-cv-surface px-3 py-2 text-left font-medium">
			{children}
		</th>
	),
	td: ({ children }: { children?: React.ReactNode }) => (
		<td className="border-b border-cv-border px-3 py-2 align-top">
			{children}
		</td>
	),
	img: ({ src, alt }: { src?: string; alt?: string }) => (
		<img
			src={src}
			alt={alt || "Screenshot"}
			{...zoomHandlers(src)}
			className="my-3 h-auto max-w-full cursor-zoom-in rounded-xl border border-cv-border"
			loading="lazy"
			draggable={false}
		/>
	),
};

/**
 * A file the agent linked (`sandbox:/path`, `file:///path`): an image opens in the lightbox,
 * anything else (or an image the server will not hand over) in the file
 * viewer, which says why when it cannot read it either.
 */
async function openSandboxFile(path: string, peerId?: string): Promise<void> {
	if (isImageFile(path)) {
		try {
			const res = await authFetch(rawFileUrl(path, peerId));
			if (res.ok) {
				openLightbox(URL.createObjectURL(await res.blob()));
				return;
			}
		} catch {
			// Falls through to the viewer, which reports the failure.
		}
	}
	requestOpenFile(path, peerId);
}

function SandboxFileLink({
	path,
	peerId,
	children,
}: {
	path: string;
	peerId?: string;
	children?: React.ReactNode;
}) {
	return (
		<a
			href={rawFileUrl(path, peerId)}
			title={path}
			className="text-cv-accent underline underline-offset-2"
			onClick={(e) => {
				e.preventDefault();
				void openSandboxFile(path, peerId);
			}}
		>
			{children}
		</a>
	);
}

function textOf(node: React.ReactNode): string {
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join("");
	return "";
}

/**
 * An image Codex linked rather than embedded, drawn in place of the link's
 * text. Codex puts these in table cells (a before/after column), so the size
 * is capped to a thumbnail; the lightbox is a tap away. Until the bytes
 * arrive, or when they never do, the link stays as it was.
 */
function SandboxThumbnail({
	path,
	peerId,
	children,
}: {
	path: string;
	peerId?: string;
	children?: React.ReactNode;
}) {
	const src = useAuthBlobUrl(rawFileUrl(path, peerId));
	const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
	if (!src || src === brokenSrc) {
		return <SandboxFileLink path={path} peerId={peerId}>{children}</SandboxFileLink>;
	}
	return (
		<img
			src={src}
			alt={textOf(children) || path}
			title={path}
			{...zoomHandlers(src)}
			onError={() => setBrokenSrc(src)}
			className="inline-block max-h-32 w-auto max-w-[min(10rem,100%)] cursor-zoom-in rounded-lg border border-cv-border object-contain align-middle"
			loading="lazy"
			draggable={false}
		/>
	);
}

type FilePathOf = (
	url: string | undefined | null,
	cwd: string | undefined | null,
) => string | null;

const ChatImage = markdownComponents.img;

/** Links and images that name a file on the agent's machine, as `pathOf` reads that agent's URLs. */
function fileLinkComponents(pathOf: FilePathOf) {
	function FileLink({ href, children }: { href?: string; children?: React.ReactNode }) {
		const owner = useContext(ConversationPeerContext);
		const path = pathOf(href, useContext(ConversationCwdContext));
		if (!path) return <ChatLink href={href}>{children}</ChatLink>;
		const peerId = remotePeerId(owner?.peerId);
		if (isImageFile(path)) {
			return <SandboxThumbnail path={path} peerId={peerId}>{children}</SandboxThumbnail>;
		}
		return <SandboxFileLink path={path} peerId={peerId}>{children}</SandboxFileLink>;
	}

	/** An embedded image: the same thumbnail as a linked one. */
	function FileImage({ src, alt }: { src?: string; alt?: string }) {
		const owner = useContext(ConversationPeerContext);
		const path = pathOf(src, useContext(ConversationCwdContext));
		if (!path) return <ChatImage src={src} alt={alt} />;
		return (
			<SandboxThumbnail path={path} peerId={remotePeerId(owner?.peerId)}>
				{alt || path}
			</SandboxThumbnail>
		);
	}

	return { ...markdownComponents, a: FileLink, img: FileImage };
}

interface MarkdownDialect {
	components: Components;
	urlTransform?: (url: string) => string;
}

const PLAIN_MARKDOWN: MarkdownDialect = { components: markdownComponents };

/** The agents that link files in a way of their own. */
const MARKDOWN_OF: Partial<Record<string, MarkdownDialect>> = {
	codex: { components: fileLinkComponents(codexFilePath), urlTransform: codexUrlTransform },
	antigravity: {
		components: fileLinkComponents(antigravityFilePath),
		urlTransform: antigravityUrlTransform,
	},
};

const MathMarkdown = lazy(() => import("./MathMarkdown"));

export function Markdown({ content }: { content: string }) {
	const { source, hasMath } = useMemo(
		() => prepareMath(processImageReferences(content)),
		[content],
	);
	const { components, urlTransform } =
		MARKDOWN_OF[useContext(ConversationAgentContext) ?? ""] ?? PLAIN_MARKDOWN;

	// Also the fallback: until the chunk is here the message reads as the agent
	// typed it, which beats a blank where a paragraph was.
	const plain = (
		<ReactMarkdown
			remarkPlugins={markdownPlugins}
			components={components}
			urlTransform={urlTransform}
		>
			{source}
		</ReactMarkdown>
	);

	return (
		<div className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
			{hasMath ? (
				<Suspense fallback={plain}>
					<MathMarkdown
						content={source}
						components={components}
						urlTransform={urlTransform}
					/>
				</Suspense>
			) : (
				plain
			)}
		</div>
	);
}

// =============================================================================
// Tool calls
// =============================================================================

/** Tool name to icon. Names differ per agent, so match on substrings. */
function toolIcon(name: string) {
	const n = name.toLowerCase();
	if (n.includes("bash") || n.includes("shell") || n.includes("exec"))
		return Terminal;
	if (n.includes("todo") || n.includes("plan")) return ListTodo;
	if (n.includes("write") || n.includes("edit") || n.includes("patch"))
		return Pencil;
	if (n.includes("read") || n.includes("view") || n.includes("cat"))
		return FileText;
	if (n.includes("grep") || n.includes("glob") || n.includes("search"))
		return Search;
	if (n.includes("web") || n.includes("fetch") || n.includes("browser"))
		return Globe;
	if (n.includes("task") || n.includes("agent")) return Bot;
	return Wrench;
}

// Todo/plan tool inputs (Claude TodoWrite, Codex update_plan)
// render as a graphical checklist instead of raw JSON.
interface TodoDisplayItem {
	text: string;
	status: "done" | "in_progress" | "pending";
}

function parseTodoInput(
	name: string,
	input: Record<string, unknown>,
): TodoDisplayItem[] | null {
	// `todos` is accepted by shape alone; a `plan` array only for Codex's
	// update_plan (Claude's ExitPlanMode has a string `plan`, filtered by
	// Array.isArray, but other tools may legitimately carry a plan array).
	const list = Array.isArray(input.todos)
		? input.todos
		: name === "update_plan" && Array.isArray(input.plan)
			? input.plan
			: null;
	if (!list || list.length === 0) return null;
	const items: TodoDisplayItem[] = [];
	for (const raw of list) {
		if (typeof raw !== "object" || raw === null) return null;
		const o = raw as Record<string, unknown>;
		const text = [o.content, o.title, o.step].find(
			(v): v is string => typeof v === "string" && v.length > 0,
		);
		if (!text) return null;
		const s = typeof o.status === "string" ? o.status : "";
		items.push({
			text,
			status:
				s === "completed" || s === "done"
					? "done"
					: s === "in_progress"
						? "in_progress"
						: "pending",
		});
	}
	return items;
}

function TodoChecklist({ items }: { items: TodoDisplayItem[] }) {
	return (
		<ul className="space-y-1">
			{items.map((item, idx) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: render-only, order-stable
				<li key={idx} className="flex items-start gap-2">
					{item.status === "done" ? (
						<Check className="mt-px h-3.5 w-3.5 shrink-0 text-th-success" />
					) : item.status === "in_progress" ? (
						<CircleDot className="mt-px h-3.5 w-3.5 shrink-0 text-cv-accent" />
					) : (
						<Circle className="mt-px h-3.5 w-3.5 shrink-0 text-cv-text-muted" />
					)}
					<span
						className={
							item.status === "done"
								? "text-cv-text-muted line-through"
								: item.status === "in_progress"
									? "text-cv-text"
									: "text-cv-text-secondary"
						}
					>
						{item.text}
					</span>
				</li>
			))}
		</ul>
	);
}

/** Long tool output: show a head, expand on demand. */
function ExpandableText({
	text,
	preview,
	language,
}: {
	text: string;
	preview: string;
	language: string | null;
}) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);

	return (
		<>
			<HighlightedCode code={expanded ? text : preview} language={language} />
			<button
				type="button"
				onClick={() => setExpanded(!expanded)}
				className="ml-2 text-cv-accent hover:underline"
			>
				{expanded ? t("conversation.collapse") : t("conversation.showAll")}
			</button>
		</>
	);
}

function ToolResultBody({
	result,
	filePath,
}: {
	result: ToolResultInfo;
	/** Path the call named, when it named one. A result never says what it is,
	 *  so the file it came from is the only clue its output has. */
	filePath: string | undefined;
}) {
	const { t } = useTranslation();
	const maxPreview = 500;
	const isLong = result.output.length > maxPreview;
	const preview = isLong
		? `${result.output.substring(0, maxPreview)}...`
		: result.output;
	const hasImages = !!result.images && result.images.length > 0;
	const hasOutput = result.output.length > 0;
	// An error is a message, not a listing: colouring it as source would only
	// argue with the red that says it failed.
	const outputLanguage = result.isError
		? null
		: languageForOutput(filePath, result.output);

	return (
		<div className="space-y-2">
			{hasOutput && (
				<pre
					className={`cv-code whitespace-pre-wrap break-all font-mono text-[length:var(--cv-fs-meta,12px)] ${
						result.isError ? "text-danger" : "text-cv-text-secondary"
					}`}
				>
					{isLong ? (
						<ExpandableText
							text={result.output}
							preview={preview}
							language={outputLanguage}
						/>
					) : (
						<HighlightedCode code={result.output} language={outputLanguage} />
					)}
				</pre>
			)}
			{hasImages && result.images && (
				<ToolImages
					images={result.images}
					className="h-auto max-w-[280px] cursor-zoom-in rounded-lg border border-cv-border"
				/>
			)}
			{!hasOutput && !hasImages && (
				<p className="font-mono text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted">
					{t("conversation.noOutput")}
				</p>
			)}
		</div>
	);
}

/** A tool result's images, each opening the lightbox on a tap. */
function ToolImages({
	images,
	className,
}: {
	images: ToolResultImage[];
	className: string;
}) {
	const imagePeerId = useContext(ConversationPeerContext)?.peerId;
	return (
		<div className="flex flex-wrap gap-2">
			{images.map((img, i) => {
				const src = toolImageSrc(img, imagePeerId, API_BASE);
				if (!src) return null;
				return (
					<img
						// biome-ignore lint/suspicious/noArrayIndexKey: images array is render-only, order-stable
						key={i}
						src={src}
						alt="Tool result"
						{...zoomHandlers(src)}
						className={className}
						loading="lazy"
						draggable={false}
					/>
				);
			})}
		</div>
	);
}

const CODE_TEXT =
	"cv-code whitespace-pre-wrap [overflow-wrap:anywhere] [tab-size:2] font-mono text-[length:var(--cv-fs-meta,12px)]";

function DiffLines({ text, sign }: { text: string; sign: "-" | "+" }) {
	const tone =
		sign === "-"
			? "bg-danger/10 text-danger"
			: "bg-th-success/10 text-th-success";
	return (
		<div className={tone}>
			{text.split("\n").map((line, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: lines of a fixed string
				<div key={i} className="flex gap-2 px-2">
					<span className="select-none opacity-60">{sign}</span>
					<span className="min-w-0">{line || " "}</span>
				</div>
			))}
		</div>
	);
}

/** A tool call's input, one field at a time (see `toolInputFields`). */
function ToolInputView({ fields }: { fields: ToolInputField[] }) {
	const labelled = fields.length > 1;
	return (
		<div className="space-y-2">
			{fields.map((field, i) => {
				const key = `${field.key}-${i}`;
				if (field.kind === "line") {
					return (
						<div
							key={key}
							className="flex gap-2 font-mono text-[length:var(--cv-fs-meta,12px)]"
						>
							<span className="shrink-0 text-cv-text-muted">{field.key}</span>
							<span className="min-w-0 break-all text-cv-text-secondary">
								{field.value}
							</span>
						</div>
					);
				}
				return (
					<div key={key} className="space-y-1">
						{labelled && (
							<div className="font-mono text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted">
								{field.key}
							</div>
						)}
						{field.kind === "block" ? (
							<pre className={`${CODE_TEXT} text-cv-text-secondary`}>
								<HighlightedCode code={field.text} language={field.language} />
							</pre>
						) : (
							<pre
								className={`${CODE_TEXT} overflow-hidden rounded-md border border-cv-border py-1`}
							>
								<DiffLines text={field.removed} sign="-" />
								<DiffLines text={field.added} sign="+" />
							</pre>
						)}
					</div>
				);
			})}
		</div>
	);
}

/** A clarify call: the question and its choices, as the tool's schema holds them. */
function ClarifyQuestions({
	questions,
	showChoices,
}: {
	questions: ClarifyQuestion[];
	/** False once every question has an answer: the card is a record then, and
	 *  its numbered choices read as something still to pick. */
	showChoices: boolean;
}) {
	return (
		<div className="space-y-2.5">
			{questions.map((q, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: questions are render-only, order-stable
				<div key={i} className="space-y-1">
					<div className="whitespace-pre-wrap text-cv-text">{q.question}</div>
					{showChoices && q.choices.length > 0 && (
						<ul className="space-y-0.5 pl-1">
							{q.choices.map((choice, j) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: choices are render-only, order-stable
								<li key={j} className="flex gap-2 font-mono text-[length:var(--cv-fs-meta,12px)]">
									<span className="shrink-0 text-cv-text-muted">{j + 1}.</span>
									<span className="min-w-0 break-words text-cv-text-secondary">{choice}</span>
								</li>
							))}
						</ul>
					)}
				</div>
			))}
		</div>
	);
}

/** What came back: the answer chosen, or that the question was not answered. */
function ClarifyAnswers({ result }: { result: ClarifyOutcome }) {
	const { t } = useTranslation();
	return (
		<div className="space-y-2">
			{result.responses.map((response, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: responses are render-only, order-stable
				<div key={i} className="space-y-0.5">
					<div className="text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted">{response.question}</div>
					<div className="whitespace-pre-wrap text-cv-text">
						{response.answer ??
							t(
								response.status === "skipped"
									? "conversation.clarifySkipped"
									: "conversation.clarifyUnanswered",
							)}
					</div>
				</div>
			))}
		</div>
	);
}

/** As tall as the first line of text, which centers the glyph on it. */
const FIRST_LINE_ICON = "h-[1lh] shrink-0";

/**
 * A tool call and its result as one card.
 *
 * The transcript stores them apart — the call on the assistant turn, the result
 * on the user turn that follows — which is how the previous layout ended up
 * showing a "System" speaker saying the output of something two screens up.
 * Pairing them by `toolUseId` puts the answer where the question was asked.
 */
function ToolCard({
	call,
	result,
	cwd,
}: {
	call?: ToolUseInfo;
	result?: ToolResultInfo;
	/** Where the agent was when it made the call, when the turn says. */
	cwd?: string;
}) {
	const { t } = useTranslation();
	const peerId = remotePeerId(useContext(ConversationPeerContext)?.peerId);
	const conversationCwd = useContext(ConversationCwdContext);
	const todos = call ? parseTodoInput(call.name, call.input) : null;
	const clarify = call && isClarifyCall(call.name) ? parseClarifyInput(call.input) : null;
	const clarifyResult = result ? parseClarifyResult(result.output) : null;
	// A card whose questions all have an answer is a record, so its choices are
	// left out; one still waiting keeps them, which is what was on offer.
	const clarifyAnswered = !!clarifyResult && clarifyResult.responses.every((r) => r.answer !== null);
	const sending = !!call && isSendFileCall(call.name);
	const sent = sending ? sentFiles(call.input, result, cwd ?? conversationCwd) : [];
	// An upload that failed is not flagged as an error by the tool.
	const undelivered = sent.some((f) => !f.delivered);
	const isError = !!result?.isError || undelivered;
	const [open, setOpen] = useState(!!todos || !!clarify || (isError && !undelivered));

	const name = call?.name ?? result?.toolName ?? t("conversation.toolResult");
	// A clarify call's own words are the question: the generic summary finds
	// nothing in a `questions` array and would leave the row blank.
	const summary = !call
		? ""
		: sending
			? sentSummary(call.input)
			: (clarify?.[0]?.question ?? getToolSummary(call.input));
	// Read/Write/Edit name a file; its extension is what tells the output what
	// language it is looking at.
	const calledPath = call
		? ((call.input.file_path ??
				call.input.filePath ??
				call.input.path ??
				call.input.notebook_path) as string | undefined)
		: undefined;
	// Open, the header is the only place a description is shown whole, since the
	// body leaves out what it repeats. A clarify card's body holds the question.
	const summaryClamp = open ? (clarify ? "truncate" : "") : "line-clamp-3";
	const Icon = isError ? TriangleAlert : sending ? Paperclip : toolIcon(name);
	const done = todos ? todos.filter((i) => i.status === "done").length : 0;
	// The picture a file read returned stays on the folded card, so the result
	// below it leaves its images out rather than drawing them twice.
	const preview = readImagePreview(call?.name ?? result?.toolName, result?.images);
	const shownResult = preview && result ? { ...result, images: undefined } : result;

	return (
		<div className="my-2 overflow-hidden rounded-xl border border-cv-border">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				className="flex w-full items-start gap-2 bg-cv-surface px-3 py-2 text-left text-[length:var(--cv-fs-meta,12px)] transition-colors hover:bg-cv-surface-hover"
				data-testid="tool-row"
			>
				<ChevronRight
					className={`${FIRST_LINE_ICON} w-3 text-cv-text-muted transition-transform ${open ? "rotate-90" : ""}`}
				/>
				<Icon
					className={`${FIRST_LINE_ICON} w-3.5 ${isError ? "text-danger" : "text-cv-text-muted"}`}
				/>
				<span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
					<span
						className={`max-w-full [overflow-wrap:anywhere] font-medium ${isError ? "text-danger" : "text-cv-text-secondary"}`}
					>
						{name}
						{todos ? ` (${done}/${todos.length})` : ""}
					</span>
					{summary && (
						// The basis is the least width worth wrapping in: beside a long
						// MCP tool name there is less, and the summary takes its own line.
						<span
							className={`min-w-0 max-w-max grow basis-[12ch] [overflow-wrap:anywhere] font-mono text-cv-text-muted ${summaryClamp}`}
							data-testid="tool-summary"
						>
							{summary}
						</span>
					)}
				</span>
			</button>
			{open && (
				<div className="space-y-3 border-t border-cv-border px-3 py-2.5">
					{todos && <TodoChecklist items={todos} />}
					{clarify && <ClarifyQuestions questions={clarify} showChoices={!clarifyAnswered} />}
					{call && !todos && !clarify && (
						<ToolInputView fields={toolInputFields(call.input, summary)} />
					)}
					{shownResult && !(preview && !shownResult.output) && (
						<div className={call ? "border-t border-cv-border pt-2.5" : ""}>
							{clarifyResult ? (
								<ClarifyAnswers result={clarifyResult} />
							) : (
								<ToolResultBody result={shownResult} filePath={calledPath} />
							)}
						</div>
					)}
				</div>
			)}
			{call && sent.length > 0 && (
				<SentFiles
					files={sent}
					caption={sentCaption(call.input) && <Markdown content={sentCaption(call.input)} />}
					callId={call.id}
					peerId={peerId}
				/>
			)}
			{preview && (
				<div className="border-t border-cv-border px-3 py-2.5">
					<ToolImages
						images={preview}
						className="h-auto max-h-60 w-auto max-w-full cursor-zoom-in rounded-lg border border-cv-border object-contain"
					/>
				</div>
			)}
		</div>
	);
}

function ThinkingBlock({ text }: { text: string }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);

	return (
		<div className="my-2">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				className="flex items-center gap-1.5 text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted hover:text-cv-text-secondary"
			>
				<Brain className="h-3.5 w-3.5 shrink-0" />
				<span>{t("conversation.thinking")}</span>
				<ChevronRight
					className={`h-3 w-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
				/>
			</button>
			{open && (
				<div className="mt-1.5 border-l-2 border-cv-border pl-3 text-cv-text-secondary italic">
					<Markdown content={text} />
				</div>
			)}
		</div>
	);
}

/** Context-continuation summaries: kept, but folded away by default. */
function SummaryCard({ text }: { text: string }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);

	return (
		<div className="my-2 overflow-hidden rounded-xl border border-cv-border">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				className="flex w-full items-start gap-2 bg-cv-surface px-3 py-2 text-left text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted transition-colors hover:bg-cv-surface-hover"
			>
				<ChevronRight
					className={`${FIRST_LINE_ICON} w-3 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				<span>{t("conversation.systemSummary")}</span>
			</button>
			{open && (
				<div className="border-t border-cv-border px-3 py-2.5 text-cv-text-secondary">
					<Markdown content={text} />
				</div>
			)}
		</div>
	);
}

/**
 * What a slash command printed (`/context`, `/cost`): laid out in columns for
 * a terminal and colored to be read, so it keeps its line breaks, its spacing
 * and its colors, and scrolls sideways rather than wrapping on a narrow
 * screen.
 */
function CommandOutputCard({ output }: { output: string }) {
	const segments = useMemo(() => ansiSegments(output), [output]);
	return (
		<div
			className="overflow-x-auto rounded-xl border border-cv-border bg-cv-surface px-3 py-2.5"
			data-testid="chat-command-output"
		>
			<pre className="w-max font-mono text-[length:var(--cv-fs-meta,12px)] leading-relaxed text-cv-text-secondary">
				{segments.map((seg, i) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reorder
						key={i}
						className={`${seg.color ? "text-[color:var(--ansi-dark)] light:text-[color:var(--ansi-light)] mono:text-[color:var(--ansi-mono)] phosphor:text-[color:var(--ansi-phosphor)]" : ""}${seg.bold ? " font-semibold text-cv-text" : ""}${seg.dim ? " opacity-70" : ""}`}
						style={
							seg.color
								? ({
										"--ansi-dark": seg.color.dark,
										"--ansi-light": seg.color.light,
										"--ansi-mono": seg.color.mono,
										"--ansi-phosphor": seg.color.phosphor,
									} as CSSProperties)
								: undefined
						}
					>
						{seg.text}
					</span>
				))}
			</pre>
		</div>
	);
}

/**
 * A turn the agent's harness wrote rather than the person: a background task
 * finishing, a Monitor event. The agent acts on it, so it stays in place as a
 * line saying what happened, not as something the person said.
 */
/**
 * News hrdle sent the main: a notice, since the person did not write it, but
 * with its links live, since each one is the way into the workspace it names.
 */
function NewsRow({ text }: { text: string }) {
	const { t } = useTranslation();
	return (
		<div
			className="flex items-start gap-2 text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted"
			data-testid="chat-news"
		>
			<Bell className="mt-[0.2em] h-3 w-3 shrink-0" />
			<div className="min-w-0 break-words">
				<div>{t("conversation.news")}</div>
				<div className="text-cv-text-secondary">
					<Markdown content={text} />
				</div>
			</div>
		</div>
	);
}

function NoticeRow({ text }: { text: string }) {
	const [head, ...rest] = text.split("\n");
	const detail = rest.join("\n").trim();
	return (
		<div
			className="flex items-start gap-2 text-[length:var(--cv-fs-meta,12px)] text-cv-text-muted"
			data-testid="chat-notice"
		>
			<Bell className="mt-[0.2em] h-3 w-3 shrink-0" />
			<div className="min-w-0">
				<div className="break-words">{head}</div>
				{detail && (
					<div className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-cv-text-secondary">
						{detail}
					</div>
				)}
			</div>
		</div>
	);
}

// =============================================================================
// Rows
// =============================================================================

/**
 * A message plus the tool results that belong to the calls it made.
 *
 * Messages that carry nothing but results of calls shown elsewhere never become
 * a row at all — they are the previous layout's "System" turns.
 */
interface DisplayRow {
	msg: ConversationMessage;
	/** Result per tool call in `msg.toolUse`, by index. */
	results: (ToolResultInfo | undefined)[];
	/** Results whose call is nowhere in this conversation (truncated history). */
	orphanResults: ToolResultInfo[];
	/** First row of a turn. A burst of tool calls is one speaker, not twelve. */
	showSpeaker: boolean;
	/** Sent from here and not yet in the transcript. */
	pending?: boolean;
	/** A turn spoken to Even AI, drawn with the main's answer as one card. */
	evenAi?: { utterance: string; reply?: string; at?: string };
	/** The main's work on an Even AI turn: its words are in the card above. */
	evenAiWork?: boolean;
}

function buildRows(messages: ConversationMessage[]): DisplayRow[] {
	const resultByCallId = new Map<string, ToolResultInfo>();
	const callIds = new Set<string>();
	for (const msg of messages) {
		for (const call of msg.toolUse ?? []) callIds.add(call.id);
		for (const result of msg.toolResult ?? []) {
			if (!resultByCallId.has(result.toolUseId))
				resultByCallId.set(result.toolUseId, result);
		}
	}

	const rows: DisplayRow[] = [];
	let prevRole: ConversationMessage["role"] | null = null;
	// What the main says until the person's next turn is its answer to Even
	// AI; the last of it is what went back, so the card shows that.
	let evenAi: { utterance: string; reply?: string; at?: string } | null = null;
	for (const msg of messages) {
		if (msg.role === "user" && !msg.toolResult?.length) {
			const utterance = evenAiUtterance(msg.content);
			if (utterance !== null) {
				evenAi = { utterance, at: msg.timestamp || undefined };
				rows.push({ msg, results: [], orphanResults: [], showSpeaker: true, evenAi });
				prevRole = null;
				continue;
			}
			evenAi = null;
		}
		if (evenAi && msg.role === "assistant") {
			if (msg.content) evenAi.reply = msg.content;
			if (!(msg.toolUse ?? []).length) continue;
		}
		const calls = msg.toolUse ?? [];
		const orphanResults = (msg.toolResult ?? []).filter(
			(r) => !callIds.has(r.toolUseId),
		);
		const hasBody =
			!!msg.content ||
			!!msg.thinking ||
			calls.length > 0 ||
			!!msg.images?.length;
		if (!hasBody && orphanResults.length === 0) continue;
		rows.push({
			msg,
			results: calls.map((c) => resultByCallId.get(c.id)),
			orphanResults,
			showSpeaker: msg.role !== prevRole,
			evenAiWork: evenAi !== null && msg.role === "assistant",
		});
		prevRole = msg.role;
	}
	return rows;
}

/** Images the person attached, above their words as the Claude app puts them. */
function AttachedImages({ images }: { images: ToolResultImage[] }) {
	const imagePeerId = useContext(ConversationPeerContext)?.peerId;
	return (
		<div className="flex max-w-[85%] flex-wrap justify-end gap-2">
			{images.map((img, i) => {
				const src = toolImageSrc(img, imagePeerId, API_BASE);
				if (!src) return null;
				return (
					<img
						// biome-ignore lint/suspicious/noArrayIndexKey: images array is render-only, order-stable
						key={i}
						src={src}
						alt="Attached"
						{...zoomHandlers(src)}
						className="max-h-48 max-w-[240px] cursor-zoom-in rounded-xl border border-cv-border object-cover"
						loading="lazy"
						draggable={false}
					/>
				);
			})}
		</div>
	);
}

/** When an Even AI turn was spoken, as the card's heading gives it: the time, and the date once it is not today. */
function evenAiTime(at: string | undefined, locale: string): string | null {
	const ts = at ? Date.parse(at) : Number.NaN;
	if (Number.isNaN(ts)) return null;
	const when = new Date(ts);
	const time = when.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
	if (when.toDateString() === new Date().toDateString()) return time;
	return `${when.toLocaleDateString(locale, { month: "numeric", day: "numeric" })} ${time}`;
}

/**
 * A turn spoken to Even AI on the glasses and the main's answer, lit as the
 * G2 lights it: the card takes Phosphor's tokens whatever the theme, so its
 * green is the Phosphor theme's own. Mono keeps its own, as it has no hue to
 * give. The answer is the main's last words of the turn, the ones that went
 * back; until they exist the card says it is waiting.
 */
function EvenAiCard({ utterance, reply, at }: { utterance: string; reply?: string; at?: string }) {
	const { t, i18n } = useTranslation();
	const { theme } = useTheme();
	const time = evenAiTime(at, i18n.language);
	return (
		<div
			className="even-ai-card rounded-card px-3.5 py-3 font-mono"
			data-palette={theme === "mono" ? undefined : "phosphor"}
			data-testid="chat-even-ai-card"
		>
			<div className="mb-1 text-[length:var(--cv-fs-meta,12px)] text-th-text-muted uppercase tracking-[0.08em]">
				{[t("evenAgent.chatLabel"), "G2", time].filter(Boolean).join(" \u00B7 ")}
			</div>
			<div className="whitespace-pre-wrap break-words">
				<span aria-hidden="true">{"> "}</span>
				{utterance}
			</div>
			{/* Drawn as any reply in the chat is: only what goes back to Even is
			    stripped to plain text, on the server. */}
			{reply ? (
				<div className="mt-1 text-cv-accent">
					<Markdown content={reply} />
				</div>
			) : (
				<div className="mt-1 text-th-text-muted">{t("evenAgent.chatWaiting")}</div>
			)}
		</div>
	);
}

/** How long after the last touch or wheel the list may still be moving on its own. */
const FLING_MS = 1200;

/** How near the top, in screens, the page above is asked for: a fling should not reach the end of what is held. */
const OLDER_WITHIN_SCREENS = 2;

/** How long after a tap a resize of the list is still the tap's doing. */
const READER_RESIZE_MS = 1000;

const MessageRow = memo(function MessageRow({
	row,
	agent,
}: {
	row: DisplayRow;
	agent?: string;
}) {
	const { msg, results, orphanResults } = row;
	const calls = msg.toolUse ?? [];
	const owner = useContext(ConversationPeerContext);

	const orphans = orphanResults.map((result) => (
		<ToolCard key={result.toolUseId} result={result} />
	));

	if (msg.role === "user") {
		if (msg.news) return <NewsRow text={msg.content} />;
		if (msg.system) return <NoticeRow text={msg.content} />;
		if (msg.commandOutput) return <CommandOutputCard output={msg.commandOutput} />;
		if (msg.summary || (msg.content && isSystemSummary(msg.content))) {
			return <SummaryCard text={msg.content} />;
		}
		if (row.evenAi) return <EvenAiCard {...row.evenAi} />;
		// The user's own turn: a bubble on the right, the one place in the view
		// where text is not the full column width.
		const words = msg.images?.length
			? withoutImagePlaceholders(msg.content)
			: msg.content;
		return (
			<div
				className={`flex flex-col items-end gap-1${row.pending ? " opacity-60" : ""}`}
				data-testid={row.pending ? "chat-pending-prompt" : undefined}
			>
				{!!msg.images?.length && <AttachedImages images={msg.images} />}
				{words && (
					<div className="max-w-[85%] rounded-2xl bg-cv-bubble px-4 py-2.5 text-cv-text">
						<Markdown content={words} />
					</div>
				)}
				{orphans.length > 0 && <div className="w-full">{orphans}</div>}
			</div>
		);
	}

	const badge = agentBadge(agent);
	const spaces = msg.content ? spaceLinksIn(msg.content, owner?.origin ?? window.location.origin) : [];
	return (
		<div>
			{row.showSpeaker && (
				<div className="mb-1 flex items-center gap-1.5">
					<span className={`h-1.5 w-1.5 rounded-full ${badge.barClassName}`} />
					<span className="text-[length:var(--cv-fs-meta,12px)] font-medium text-cv-text-muted">
						{badge.label}
					</span>
				</div>
			)}
			{msg.thinking && !row.evenAiWork && <ThinkingBlock text={msg.thinking} />}
			{msg.content && !row.evenAiWork && (
				<div className="text-cv-text">
					<Markdown content={msg.content} />
				</div>
			)}
			{spaces.map((name) => (
				<SpacePreviewCard key={name} name={name} peerId={owner?.peerId} />
			))}
			{calls.map((call, idx) => (
				<ToolCard key={call.id} call={call} result={results[idx]} cwd={msg.cwd} />
			))}
			{orphans}
		</div>
	);
});

// =============================================================================
// Viewer
// =============================================================================

export interface PendingPrompt {
	text: string;
	/** The uploads that went with it, shown until the transcript's copies arrive. */
	images?: ToolResultImage[];
}

interface ConversationViewerProps {
	title: string;
	subtitle?: string;
	messages: ConversationMessage[];
	isLoading: boolean;
	onClose: () => void;
	onResume?: () => void;
	/**
	 * Go to the workspace this conversation is running in. Given together with
	 * `isActive`, the footer button goes there instead of resuming: the
	 * conversation is not stopped, so there is nothing to resume.
	 */
	onNavigate?: () => void;
	isResuming?: boolean;
	/**
	 * Why the last resume did not happen. Shown here because this view covers
	 * the list the caller would otherwise report it on.
	 */
	resumeError?: string | null;
	scrollToBottom?: boolean;
	/**
	 * Changes each time the person sends from the composer. The view jumps to
	 * the end and follows from there, even if they had scrolled up to read:
	 * having just written, the next thing they want is the reply.
	 */
	followSignal?: number;
	/**
	 * A prompt sent from the composer that the transcript does not hold yet,
	 * shown as the last turn until it does. A slash command is written only
	 * once it has run - `/compact` a minute later, `/model` once its panel
	 * closes - and a prompt sent mid-turn only once the agent takes it in, so
	 * without this the view shows nothing for what was just sent.
	 */
	pendingPrompt?: PendingPrompt | null;
	isActive?: boolean; // Whether the session is actively running
	onRefresh?: () => void; // Callback to refresh conversation
	inline?: boolean; // If true, render inline instead of fullscreen modal
	/** Agent that produced these messages. Switches the assistant label. */
	agent?: string;
	/** The peer the conversation is on, for the images and links in it. */
	peerId?: string;
	/** The directory the conversation ran in, for Codex's relative file links. */
	workingDir?: string;
	/** Messages precede the first one given, read in with `onLoadOlder`. */
	hasOlder?: boolean;
	loadingOlder?: boolean;
	/** Called as the reader nears the top while `hasOlder`. */
	onLoadOlder?: () => void;
}

export function ConversationViewer({
	title,
	subtitle,
	messages,
	isLoading,
	onClose,
	onResume,
	onNavigate,
	isResuming,
	resumeError,
	scrollToBottom = false,
	followSignal = 0,
	pendingPrompt = null,
	isActive = false,
	onRefresh,
	inline = false,
	agent,
	peerId,
	workingDir,
	hasOlder = false,
	loadingOlder = false,
	onLoadOlder,
}: ConversationViewerProps) {
	const { t } = useTranslation();
	const { peers } = usePeers();
	const peerOwner = useMemo((): LinkOwner | undefined => {
		const id = remotePeerId(peerId);
		if (!id) return undefined;
		return { peerId: id, origin: peerOrigin(peers.find((p) => p.id === id)?.url) };
	}, [peerId, peers]);
	const parentRef = useRef<HTMLDivElement>(null);
	const [prevRowCount, setPrevRowCount] = useState(0);
	const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

	const rows = useMemo(() => {
		const built = buildRows(messages);
		if (!pendingPrompt) return built;
		const last = built[built.length - 1];
		built.push({
			msg: {
				role: "user",
				content: pendingPrompt.text,
				images: pendingPrompt.images,
			},
			results: [],
			orphanResults: [],
			showSpeaker: last?.msg.role !== "user",
			pending: true,
		});
		return built;
	}, [messages, pendingPrompt]);

	// Inline images (rendered by markdownComponents) dispatch this event when
	// tapped. Listening at the component level (rather than event delegation
	// on the scroll container) sidesteps cases where parent handlers swallow
	// the click on touch devices.
	useEffect(() => {
		const onZoom = (e: Event) => {
			const detail = (e as CustomEvent<{ src: string }>).detail;
			if (detail?.src) setLightboxSrc(detail.src);
		};
		window.addEventListener("hrdle-image-zoom", onZoom);
		return () => window.removeEventListener("hrdle-image-zoom", onZoom);
	}, []);

	const closeLightbox = useCallback(() => setLightboxSrc(null), []);

	const chatFont = useChatFontSize();
	const { fontSize, changeFontSize, resetFontSize } = chatFont;
	const [showFontSizeIndicator, setShowFontSizeIndicator] = useState(false);
	const fontSizeIndicatorTimerRef = useRef<number | null>(null);

	// Briefly show the size indicator after any change
	useEffect(() => {
		setShowFontSizeIndicator(true);
		if (fontSizeIndicatorTimerRef.current)
			clearTimeout(fontSizeIndicatorTimerRef.current);
		fontSizeIndicatorTimerRef.current = window.setTimeout(
			() => setShowFontSizeIndicator(false),
			1200,
		);
		return () => {
			if (fontSizeIndicatorTimerRef.current)
				clearTimeout(fontSizeIndicatorTimerRef.current);
		};
	}, [fontSize]);

	usePinchFontSize(parentRef, chatFont);

	// Whether the reader is at the live edge. Streaming output only follows the
	// scroll when they are — otherwise reading older output yanks them back.
	const atBottomRef = useRef(true);
	// A finger on the list, or the fling it left behind. Moving the scroll
	// position under either stops the gesture dead on a phone, which while an
	// agent works and rows keep arriving reads as a list that will not scroll.
	const touchingRef = useRef(false);
	const lastInputRef = useRef(0);
	const followPendingRef = useRef(false);
	// Set by a move up by hand and cleared only back at the very end, so the
	// slack below the last message cannot quietly put the reader back on the
	// live edge they just left.
	const leftEdgeRef = useRef(false);
	const userScrolling = useCallback(
		() => touchingRef.current || performance.now() - lastInputRef.current < FLING_MS,
		[],
	);
	useEffect(() => {
		const el = parentRef.current;
		if (!el) return;
		const onInput = () => {
			lastInputRef.current = performance.now();
		};
		const onTouchStart = () => {
			touchingRef.current = true;
			onInput();
		};
		const onTouchEnd = () => {
			touchingRef.current = false;
			onInput();
		};
		el.addEventListener("touchstart", onTouchStart, { passive: true });
		el.addEventListener("touchend", onTouchEnd, { passive: true });
		el.addEventListener("touchcancel", onTouchEnd, { passive: true });
		el.addEventListener("wheel", onInput, { passive: true });
		return () => {
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchend", onTouchEnd);
			el.removeEventListener("touchcancel", onTouchEnd);
			el.removeEventListener("wheel", onInput);
		};
	}, []);
	// New rows arrived while the reader was away from the end.
	const [unseen, setUnseen] = useState(false);
	const applyEdge = useCallback((next: EdgeState) => {
		leftEdgeRef.current = next.leftEdge;
		atBottomRef.current = next.atBottom;
		if (next.atBottom) setUnseen(false);
	}, []);
	const edgeState = useCallback(
		(): EdgeState => ({
			leftEdge: leftEdgeRef.current,
			atBottom: atBottomRef.current,
		}),
		[],
	);
	useEffect(() => {
		const el = parentRef.current;
		if (!el) return;
		let lastTop = el.scrollTop;
		const onScroll = () => {
			const top = el.scrollTop;
			const movedUp = top < lastTop - 1;
			const movedUpByHand = userScrolling() && movedUp;
			lastTop = top;
			applyEdge(afterScroll(edgeState(), el, movedUpByHand, CV_BOTTOM_SPACE));
			settleRef.current();
			if (movedUp && top < el.clientHeight * OLDER_WITHIN_SCREENS) loadOlderRef.current();
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [userScrolling, applyEdge, edgeState]);

	// Opening a card grows the list under the reader without scrolling it, so
	// the scroll handler never hears of it. The column is resized only once the
	// virtualizer has measured the row, a frame or two after the tap.
	const readerActedAtRef = useRef(-Infinity);
	useEffect(() => {
		const el = parentRef.current;
		const column = el?.firstElementChild;
		if (!el || !column) return;
		const onAct = () => {
			readerActedAtRef.current = performance.now();
		};
		const ro = new ResizeObserver(() => {
			if (performance.now() - readerActedAtRef.current > READER_RESIZE_MS) return;
			applyEdge(afterReaderResize(edgeState(), el, CV_BOTTOM_SPACE));
		});
		el.addEventListener("click", onAct, true);
		el.addEventListener("keydown", onAct, true);
		ro.observe(column);
		return () => {
			el.removeEventListener("click", onAct, true);
			el.removeEventListener("keydown", onAct, true);
			ro.disconnect();
		};
	}, [applyEdge, edgeState]);

	// A row that arrived mid-gesture was not followed; once the list comes to
	// rest at the bottom, catch up with it. Armed by the deferral itself as
	// well as by scrolling, because a tap moves nothing and fires no scroll.
	const settleTimerRef = useRef<number | undefined>(undefined);
	const settleRef = useRef(() => {});
	settleRef.current = () => {
		window.clearTimeout(settleTimerRef.current);
		settleTimerRef.current = window.setTimeout(() => {
			if (!followPendingRef.current) return;
			if (userScrolling()) {
				settleRef.current();
				return;
			}
			followPendingRef.current = false;
			if (atBottomRef.current && !(parentRef.current && watchingVideo(parentRef.current))) followEndRef.current();
		}, FLING_MS);
	};
	useEffect(() => () => window.clearTimeout(settleTimerRef.current), []);

	// Calls whose video or sound has been started: their rows stay rendered
	// wherever the reader scrolls and however many messages arrive, because a
	// player that is taken out of the page stops and starts over.
	const [keptCalls, setKeptCalls] = useState<ReadonlySet<string>>(new Set());
	const keepMounted = useCallback((callId: string) => {
		setKeptCalls((prev) => (prev.has(callId) ? prev : new Set(prev).add(callId)));
	}, []);
	const keptRows = useMemo(() => {
		if (keptCalls.size === 0) return [];
		return rows.flatMap((row, i) => (row.msg.toolUse?.some((c) => keptCalls.has(c.id)) ? [i] : []));
	}, [rows, keptCalls]);
	const rangeExtractor = useCallback(
		(range: Range) => withKept(defaultRangeExtractor(range), keptRows),
		[keptRows],
	);

	// Read in what precedes the first row: as the reader nears the top, and at
	// once when the rows do not fill the screen, since then nothing scrolls.
	const loadOlderRef = useRef(() => {});
	loadOlderRef.current = () => {
		if (hasOlder && !loadingOlder) onLoadOlder?.();
	};
	useEffect(() => {
		const el = parentRef.current;
		if (el && rows.length > 0 && el.scrollHeight <= el.clientHeight) loadOlderRef.current();
	}, [rows, hasOlder, loadingOlder]);

	// Rows read in above the first keep the ones on screen where they were.
	// The virtualizer does that itself for a render whose edge rows changed
	// with `anchorTo: "end"`, before it lays out a single row: moving the
	// scroll position afterwards left it measuring the new rows against the
	// old position, and the reader was carried a screen away. Only for that
	// render, since "end" also pins a list sitting at its end as rows grow.
	const firstRowKeyRef = useRef<string | undefined>(undefined);
	const prevFirst = firstRowKeyRef.current;
	const prepended =
		prevFirst !== undefined &&
		rows[0]?.msg.id !== prevFirst &&
		rows.some((r, i) => i > 0 && r.msg.id === prevFirst);
	useEffect(() => {
		firstRowKeyRef.current = rows[0]?.msg.id;
	}, [rows]);

	const virtualizer = useVirtualizer({
		anchorTo: prepended ? "end" : "start",
		rangeExtractor,
		count: rows.length,
		// Measured heights belong to a message, not to a position: a row that
		// moves (a pending prompt replaced by its transcript copy, tool results
		// folding into their call) would otherwise inherit another row's height
		// and be measured again, and every measurement above the fold moves
		// the scroll position.
		getItemKey: (index) => rows[index]?.msg.id ?? (rows[index]?.pending ? "pending" : index),
		getScrollElement: () => parentRef.current,
		estimateSize: (index) => {
			// Better estimate based on content length to reduce scroll jank
			const row = rows[index];
			if (!row) return 120;
			const len = row.msg.content?.length || 0;
			const tools = (row.msg.toolUse ?? []).reduce((h, c) => h + (isSendFileCall(c.name) ? 320 : 40), 0);
			if (len < 100) return 72 + tools;
			if (len < 500) return 160 + tools;
			if (len < 2000) return 320 + tools;
			return 520 + tools;
		},
		// Rows are laid out one after another, and text gives them heights like
		// 89.5px. The library's own measure rounds each, so every row kept above
		// the screen moved what is on it by a fraction as rows came and went.
		measureElement: (element, entry, { itemSizeCache, options, indexFromElement }) =>
			entry?.borderBoxSize[0]?.blockSize ??
			itemSizeCache.get(options.getItemKey(indexFromElement(element))) ??
			element.getBoundingClientRect().height,
		overscan: 10,
	});

	const scrollToEnd = useCallback(() => {
		if (rows.length > 0) {
			virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
		}
	}, [virtualizer, rows.length]);

	// Only rows added at the end are new to the reader; rows read in above are not.
	const lastRowKeyRef = useRef<unknown>(undefined);
	useEffect(() => {
		if (scrollToBottom && rows.length > 0 && !isLoading) {
			const lastKey = rows[rows.length - 1]?.msg.id ?? rows.length;
			const appended = lastKey !== lastRowKeyRef.current;
			lastRowKeyRef.current = lastKey;
			if (rows.length > prevRowCount && (appended || prevRowCount === 0)) {
				if (atBottomRef.current && parentRef.current && watchingVideo(parentRef.current)) {
					setUnseen(true);
				} else if (atBottomRef.current) {
					if (userScrolling()) {
						followPendingRef.current = true;
						settleRef.current();
					} else {
						requestAnimationFrame(() => {
							scrollToEnd();
						});
					}
				} else if (prevRowCount > 0) {
					setUnseen(true);
				}
			}
			setPrevRowCount(rows.length);
		}
	}, [rows.length, isLoading, scrollToBottom, prevRowCount, scrollToEnd]);

	const rowsLenRef = useRef(rows.length);
	rowsLenRef.current = rows.length;
	const followEndRef = useRef(scrollToEnd);
	followEndRef.current = scrollToEnd;

	const followFromHere = useCallback(() => {
		applyEdge({ leftEdge: false, atBottom: true });
		requestAnimationFrame(() => {
			if (rowsLenRef.current > 0) {
				virtualizer.scrollToIndex(rowsLenRef.current - 1, { align: "end" });
			}
		});
	}, [applyEdge, virtualizer]);

	useEffect(() => {
		if (followSignal === 0) return;
		followFromHere();
	}, [followSignal, followFromHere]);

	// The view itself made shorter (a keyboard brought up beside it, from
	// above or below): a reader at the end stays at the end, rather than the
	// last turn going under whatever took the room. Whether they were at the
	// end is taken from before the change: the browser may move the scroll
	// first, and that reads as the reader leaving the end.
	useEffect(() => {
		const el = parentRef.current;
		if (!el) return;
		let height = el.clientHeight;
		let atEnd = atBottomRef.current;
		const onScroll = () => {
			if (el.clientHeight === height) atEnd = atBottomRef.current;
		};
		const ro = new ResizeObserver(() => {
			const h = el.clientHeight;
			if (h === height) return;
			height = h;
			if (h === 0 || !atEnd || watchingVideo(el)) return;
			// At once, so no frame shows the end under the keyboard; then by the
			// list itself, once it has measured the new height.
			el.scrollTop = el.scrollHeight - h;
			requestAnimationFrame(() => followEndRef.current());
		});
		el.addEventListener("scroll", onScroll, { passive: true });
		ro.observe(el);
		return () => {
			el.removeEventListener("scroll", onScroll);
			ro.disconnect();
		};
	}, []);

	// Snap to bottom when the container becomes visible (e.g. unhidden after
	// mounting under display:none). Without this, scrollToEnd above runs while
	// the parent has 0 height and silently no-ops.
	useEffect(() => {
		if (!scrollToBottom) return;
		const el = parentRef.current;
		if (!el) return;
		let prevHeight = el.clientHeight;
		const ro = new ResizeObserver(() => {
			const h = el.clientHeight;
			if (h > 0 && prevHeight === 0 && rowsLenRef.current > 0) {
				requestAnimationFrame(() => {
					virtualizer.scrollToIndex(rowsLenRef.current - 1, { align: "end" });
				});
			}
			prevHeight = h;
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [scrollToBottom, virtualizer]);

	// Auto-refresh when session is active (silently in background)
	useEffect(() => {
		if (!isActive || !onRefresh) return;
		const interval = setInterval(() => {
			onRefresh();
		}, 3000);
		return () => clearInterval(interval);
	}, [isActive, onRefresh]);

	const containerClass = inline
		? "h-full flex flex-col relative bg-cv-bg"
		: "fixed inset-0 z-50 flex flex-col bg-cv-bg";

	return (
		<WorkspaceGroupsProvider>
		<ConversationPeerContext.Provider value={peerOwner}>
		<ConversationAgentContext.Provider value={agent}>
		<ConversationCwdContext.Provider value={workingDir}>
		<KeepMountedContext.Provider value={keepMounted}>
		<div className={containerClass}>
			{/* Floating font-size controls (bottom-left) — only visible when the
          user is actively changing the size (via pinch / button) or hovering
          the bottom-left hot-zone on desktop. Tap the small "Aa" badge on
          touch devices to reveal. */}
			{inline && (
				<div className="group absolute bottom-2 left-2 z-30">
					<button
						type="button"
						onClick={() => {
							setShowFontSizeIndicator(true);
							if (fontSizeIndicatorTimerRef.current)
								clearTimeout(fontSizeIndicatorTimerRef.current);
							fontSizeIndicatorTimerRef.current = window.setTimeout(
								() => setShowFontSizeIndicator(false),
								4000,
							);
						}}
						className={`flex h-6 w-6 items-center justify-center rounded text-[10px] font-medium text-cv-text-muted transition-opacity hover:text-cv-text ${
							showFontSizeIndicator
								? "opacity-0"
								: "opacity-60 hover:opacity-100"
						}`}
						aria-label="Show font size controls"
						title="Font size"
					>
						Aa
					</button>
					<div
						className={`absolute bottom-0 left-0 flex items-center gap-1 transition-opacity duration-150 ${
							showFontSizeIndicator
								? "pointer-events-auto opacity-100"
								: "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
						}`}
					>
						<div className="flex items-center rounded-lg border border-cv-border bg-cv-surface">
							<button
								type="button"
								onClick={() => changeFontSize(-1)}
								className="flex h-7 w-7 items-center justify-center text-sm text-cv-text-secondary transition-colors hover:bg-cv-surface-hover hover:text-cv-text"
								aria-label="Decrease font size"
								title="Decrease font size"
							>
								−
							</button>
							<button
								type="button"
								onClick={resetFontSize}
								className="h-7 border-x border-cv-border px-1.5 text-[10px] text-cv-text-muted transition-colors hover:bg-cv-surface-hover hover:text-cv-text"
								aria-label="Reset font size"
								title="Reset font size"
							>
								A
							</button>
							<button
								type="button"
								onClick={() => changeFontSize(1)}
								className="flex h-7 w-7 items-center justify-center text-sm text-cv-text-secondary transition-colors hover:bg-cv-surface-hover hover:text-cv-text"
								aria-label="Increase font size"
								title="Increase font size"
							>
								＋
							</button>
						</div>
						<div className="rounded bg-cv-surface px-2 py-1 text-[11px] font-medium text-cv-text-secondary">
							{fontSize}px
						</div>
					</div>
				</div>
			)}

			{loadingOlder && (
				<div
					className="pointer-events-none absolute left-1/2 top-2 z-20 -translate-x-1/2 rounded-full bg-cv-surface px-3 py-1 text-[11px] text-cv-text-muted shadow"
					data-testid="conversation-loading-older"
				>
					{t("conversation.loadingOlder")}
				</div>
			)}

			{/* Messages */}
			<div
				ref={parentRef}
				className="relative flex-1 select-text overflow-y-auto overscroll-contain"
				data-testid="conversation-scroll"
				style={{
					WebkitUserSelect: "text",
					userSelect: "text",
					WebkitTouchCallout: "default",
					...chatFontStyle(fontSize),
				}}
			>
				<div
					className="mx-auto w-full max-w-[46rem] px-4 pt-5"
					style={{
						paddingBottom: `calc(env(safe-area-inset-bottom, 0px) + ${CV_BOTTOM_SPACE}px)`,
					}}
				>
					{isLoading ? (
						<div className="py-10 text-center text-cv-text-muted">
							{t("common.loading")}
						</div>
					) : rows.length === 0 ? (
						<div className="py-10 text-center text-cv-text-muted">
							{t("conversation.noMessages")}
						</div>
					) : (
						<div
							style={{
								height: `${virtualizer.getTotalSize()}px`,
								width: "100%",
								position: "relative",
							}}
						>
							<div
								style={{
									position: "absolute",
									top: 0,
									left: 0,
									width: "100%",
									transform: `translateY(${virtualizer.getVirtualItems()[0]?.start ?? 0}px)`,
								}}
							>
								{virtualizer.getVirtualItems().map((virtualRow, i, items) => (
									<Fragment key={virtualRow.key}>
									{/* Rows left out between a kept one and the ones in view. */}
									{i > 0 && virtualRow.index > items[i - 1].index + 1 && (
										<div style={{ height: virtualRow.start - items[i - 1].end }} />
									)}
									<div
										data-index={virtualRow.index}
										ref={virtualizer.measureElement}
									>
										<div
											className={
												rows[virtualRow.index]?.showSpeaker
													? "pb-1 pt-5"
													: "pb-1"
											}
										>
											<MessageRow row={rows[virtualRow.index]} agent={agent} />
										</div>
									</div>
									</Fragment>
								))}
							</div>
						</div>
					)}
				</div>
			</div>

			{unseen && (
				<button
					type="button"
					onClick={followFromHere}
					className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-cv-border bg-cv-surface px-3 py-1.5 text-[12px] font-medium text-cv-text shadow-md transition-colors hover:bg-cv-surface-hover"
				>
					<ArrowDown className="h-3.5 w-3.5" />
					{t("conversation.jumpToLatest")}
				</button>
			)}

			{!inline && resumeError && (
				<div
					role="alert"
					className="shrink-0 border-t border-cv-border bg-danger/15 px-3 py-2 text-[12px] text-danger"
				>
					{resumeError}
				</div>
			)}

			{/* Footer - only show in modal mode */}
			{!inline && (
				<div className="flex shrink-0 items-center border-t border-cv-border bg-cv-bg px-3 py-2">
					<button
						type="button"
						onClick={onClose}
						className="p-1.5 text-cv-text-muted transition-colors hover:text-cv-text"
						aria-label="Close"
					>
						<ChevronLeft className="h-5 w-5" />
					</button>
					<div className="ml-2 min-w-0 flex-1">
						<h2 className="truncate text-[13px] font-medium text-cv-text">
							{title}
						</h2>
						{subtitle && (
							<p className="truncate text-[11px] text-cv-text-muted">
								{subtitle}
							</p>
						)}
					</div>
					{isActive && onNavigate ? (
						<button
							type="button"
							onClick={onNavigate}
							className="ml-2 shrink-0 rounded-lg bg-cv-accent px-3 py-1.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
						>
							{t("session.navigate")}
						</button>
					) : (
						onResume && (
							<button
								type="button"
								onClick={onResume}
								disabled={isResuming}
								className="ml-2 shrink-0 rounded-lg bg-cv-accent px-3 py-1.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
							>
								{isResuming ? t("session.resuming") : t("session.resume")}
							</button>
						)
					)}
				</div>
			)}

			{lightboxSrc && (
				<ImageLightbox src={lightboxSrc} onClose={closeLightbox} />
			)}
		</div>
		</KeepMountedContext.Provider>
		</ConversationCwdContext.Provider>
		</ConversationAgentContext.Provider>
		</ConversationPeerContext.Provider>
		</WorkspaceGroupsProvider>
	);
}
