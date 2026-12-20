/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { ChevronLeft, ChevronRight, Minus, Plus, WrapText } from "lucide-react";
import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import "highlight.js/styles/github-dark.css";
import { useLineSelection } from "../../hooks/useLineSelection";
import { usePinchZoom } from "../../hooks/usePinchZoom";
import {
	MAX_FONTSIZE,
	MIN_FONTSIZE,
	useViewerSettings,
} from "../../hooks/useViewerSettings";
import { highlightCode } from "../../utils/highlight";
import { buttonClass } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { getLanguageFromPath } from "./language-detect";
import { PromptComposer } from "./PromptComposer";

interface DiffViewerProps {
	oldContent?: string;
	newContent?: string;
	fileName?: string;
	filePath?: string;
	toolName?: "Write" | "Edit" | "git";
	unifiedDiff?: string;
	onCopyPrompt?: (text: string) => void;
}

interface DiffLine {
	type: "add" | "remove" | "context" | "hunk";
	content: string;
	oldLineNum?: number;
	newLineNum?: number;
}

function computeDiff(oldText: string, newText: string): DiffLine[] {
	const oldLines = oldText.split("\n");
	const newLines = newText.split("\n");
	const result: DiffLine[] = [];

	const lcs = computeLCS(oldLines, newLines);

	let oldIdx = 0;
	let newIdx = 0;
	let lcsIdx = 0;

	while (oldIdx < oldLines.length || newIdx < newLines.length) {
		if (
			lcsIdx < lcs.length &&
			oldIdx < oldLines.length &&
			oldLines[oldIdx] === lcs[lcsIdx]
		) {
			if (newIdx < newLines.length && newLines[newIdx] === lcs[lcsIdx]) {
				result.push({
					type: "context",
					content: oldLines[oldIdx],
					oldLineNum: oldIdx + 1,
					newLineNum: newIdx + 1,
				});
				oldIdx++;
				newIdx++;
				lcsIdx++;
			} else {
				result.push({
					type: "add",
					content: newLines[newIdx],
					newLineNum: newIdx + 1,
				});
				newIdx++;
			}
		} else if (
			lcsIdx < lcs.length &&
			newIdx < newLines.length &&
			newLines[newIdx] === lcs[lcsIdx]
		) {
			result.push({
				type: "remove",
				content: oldLines[oldIdx],
				oldLineNum: oldIdx + 1,
			});
			oldIdx++;
		} else if (oldIdx < oldLines.length && newIdx < newLines.length) {
			result.push({
				type: "remove",
				content: oldLines[oldIdx],
				oldLineNum: oldIdx + 1,
			});
			result.push({
				type: "add",
				content: newLines[newIdx],
				newLineNum: newIdx + 1,
			});
			oldIdx++;
			newIdx++;
		} else if (oldIdx < oldLines.length) {
			result.push({
				type: "remove",
				content: oldLines[oldIdx],
				oldLineNum: oldIdx + 1,
			});
			oldIdx++;
		} else if (newIdx < newLines.length) {
			result.push({
				type: "add",
				content: newLines[newIdx],
				newLineNum: newIdx + 1,
			});
			newIdx++;
		}
	}

	return result;
}

function computeLCS(a: string[], b: string[]): string[] {
	const m = a.length;
	const n = b.length;

	const dp: number[][] = Array(m + 1)
		.fill(null)
		.map(() => Array(n + 1).fill(0));

	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			if (a[i - 1] === b[j - 1]) {
				dp[i][j] = dp[i - 1][j - 1] + 1;
			} else {
				dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
			}
		}
	}

	const lcs: string[] = [];
	let i = m,
		j = n;
	while (i > 0 && j > 0) {
		if (a[i - 1] === b[j - 1]) {
			lcs.unshift(a[i - 1]);
			i--;
			j--;
		} else if (dp[i - 1][j] > dp[i][j - 1]) {
			i--;
		} else {
			j--;
		}
	}

	return lcs;
}

function parseUnifiedDiff(diff: string): DiffLine[] {
	const lines = diff.split("\n");
	const result: DiffLine[] = [];
	let oldLineNum = 0;
	let newLineNum = 0;

	for (const line of lines) {
		if (
			line.startsWith("---") ||
			line.startsWith("+++") ||
			line.startsWith("diff ") ||
			line.startsWith("index ")
		) {
			continue;
		}

		if (line.startsWith("@@")) {
			const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
			if (match) {
				oldLineNum = parseInt(match[1], 10);
				newLineNum = parseInt(match[2], 10);
			}
			result.push({
				type: "hunk",
				content: line,
				oldLineNum: undefined,
				newLineNum: undefined,
			});
			continue;
		}

		if (line.startsWith("\\")) continue;

		if (line.startsWith("+")) {
			result.push({
				type: "add",
				content: line.slice(1),
				newLineNum: newLineNum++,
			});
		} else if (line.startsWith("-")) {
			result.push({
				type: "remove",
				content: line.slice(1),
				oldLineNum: oldLineNum++,
			});
		} else if (line.startsWith(" ")) {
			result.push({
				type: "context",
				content: line.slice(1),
				oldLineNum: oldLineNum++,
				newLineNum: newLineNum++,
			});
		}
	}

	return result;
}

function changeLines(
	oldContent: string | undefined,
	newContent: string | undefined,
	toolName: DiffViewerProps["toolName"],
): DiffLine[] {
	if (toolName === "Write") {
		return (newContent || "").split("\n").map(
			(content, i): DiffLine => ({ type: "add", content, newLineNum: i + 1 }),
		);
	}
	return computeDiff(oldContent || "", newContent || "");
}

/** Lines an agent's change added and removed, as its diff counts them. */
export function changeStats(
	oldContent: string | undefined,
	newContent: string | undefined,
	toolName: "Write" | "Edit",
): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const l of changeLines(oldContent, newContent, toolName)) {
		if (l.type === "add") added++;
		else if (l.type === "remove") removed++;
	}
	return { added, removed };
}

export function DiffViewer({
	oldContent,
	newContent,
	fileName,
	filePath,
	toolName = "Edit",
	unifiedDiff,
	onCopyPrompt,
}: DiffViewerProps) {
	const { t } = useTranslation();
	const scrollContainerRef = useRef<HTMLDivElement>(null);
	const {
		wordWrap,
		toggleWordWrap,
		fontSize,
		setFontSize,
		commitFontSize,
		resetFontSize,
	} = useViewerSettings(fileName);
	const { selection, handleLineClick, isLineSelected, clearSelection } =
		useLineSelection();

	usePinchZoom({
		ref: scrollContainerRef,
		value: fontSize,
		min: MIN_FONTSIZE,
		max: MAX_FONTSIZE,
		onChange: setFontSize,
		onCommit: commitFontSize,
	});

	const scrollRight = useCallback(() => {
		if (scrollContainerRef.current) {
			scrollContainerRef.current.scrollLeft += 200;
		}
	}, []);

	const scrollLeft = useCallback(() => {
		if (scrollContainerRef.current) {
			scrollContainerRef.current.scrollLeft -= 200;
		}
	}, []);

	const language = useMemo(() => {
		if (!fileName) return "plaintext";
		return getLanguageFromPath(fileName);
	}, [fileName]);

	const diffLines = useMemo(() => {
		if (unifiedDiff) {
			return parseUnifiedDiff(unifiedDiff);
		}

		return changeLines(oldContent, newContent, toolName);
	}, [oldContent, newContent, toolName, unifiedDiff]);

	// Build highlighted line map from diff lines
	const highlightedMap = useMemo(() => {
		if (language === "plaintext") return null;

		// Reconstruct new-side (context + add) and old-side (context + remove)
		const newSide: { idx: number; content: string }[] = [];
		const oldSide: { idx: number; content: string }[] = [];

		for (let i = 0; i < diffLines.length; i++) {
			const line = diffLines[i];
			if (line.type === "hunk") continue;
			if (line.type === "add" || line.type === "context") {
				newSide.push({ idx: i, content: line.content });
			}
			if (line.type === "remove" || line.type === "context") {
				oldSide.push({ idx: i, content: line.content });
			}
		}

		const highlightedNew = highlightCode(
			newSide.map((l) => l.content).join("\n"),
			language,
		);
		const highlightedOld = highlightCode(
			oldSide.map((l) => l.content).join("\n"),
			language,
		);

		const result = new Map<number, string>();

		// Map new-side (context + add lines)
		for (let i = 0; i < newSide.length; i++) {
			result.set(newSide[i].idx, highlightedNew[i] || "");
		}

		// Map old-side (remove lines only; context already mapped from new-side)
		for (let i = 0; i < oldSide.length; i++) {
			if (!result.has(oldSide[i].idx)) {
				result.set(oldSide[i].idx, highlightedOld[i] || "");
			}
		}

		return result;
	}, [diffLines, language]);

	const stats = useMemo(() => {
		const added = diffLines.filter((l) => l.type === "add").length;
		const removed = diffLines.filter((l) => l.type === "remove").length;
		return { added, removed };
	}, [diffLines]);

	const lineHeight = `${fontSize * 1.5}px`;
	const gutterFontSize = `${Math.max(10, fontSize - 2)}px`;

	return (
		<div className="flex flex-col h-full bg-th-bg text-th-text font-mono text-sm">
			{/* One bar: what the change is, then how it is drawn. The file's
			    name is in the screen's own header above. */}
			<div className="flex min-h-tap shrink-0 items-center gap-3 border-b border-th-border bg-th-surface pr-1 pl-3 font-sans text-body">
				{toolName && toolName !== "git" && (
					<span className="shrink-0 rounded-chip bg-th-surface-active px-2 py-0.5 text-caption font-medium text-th-text-soft">
						{toolName === "Write" ? t("files.newFile") : t("files.edited")}
					</span>
				)}
				<span className="instrument flex shrink-0 items-center gap-0.5 text-th-text" title={t("files.added")}>
					<Plus className="h-3 w-3" aria-hidden="true" />
					{stats.added}
					<span className="sr-only"> {t("files.added")}</span>
				</span>
				<span className="instrument flex shrink-0 items-center gap-0.5 text-th-text-muted" title={t("files.removed")}>
					<Minus className="h-3 w-3" aria-hidden="true" />
					{stats.removed}
					<span className="sr-only"> {t("files.removed")}</span>
				</span>
				<div className="ml-auto flex items-center">
					{!wordWrap && (
						<>
							<IconButton label={t("files.scrollLeft")} icon={<ChevronLeft />} onClick={scrollLeft} />
							<IconButton label={t("files.scrollRight")} icon={<ChevronRight />} onClick={scrollRight} />
						</>
					)}
					<button
						type="button"
						onClick={resetFontSize}
						className={`${buttonClass("quiet")} instrument px-2 font-mono font-normal`}
						title={t("files.resetFontSizeHint")}
					>
						{fontSize}px
					</button>
					<IconButton
						label={wordWrap ? t("files.wrapOff") : t("files.wrapOn")}
						icon={<WrapText />}
						active={wordWrap}
						onClick={toggleWordWrap}
					/>
				</div>
			</div>

			{/* Diff content */}
			<div ref={scrollContainerRef} className="flex-1 overflow-auto">
				<div className={`min-h-full ${wordWrap ? "" : "min-w-fit"}`}>
					{diffLines.map((line, i) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: diff line position is the natural key
							key={i}
							className={`flex min-w-full ${
								line.type === "add"
									? "bg-th-success/10"
									: line.type === "remove"
										? "bg-th-error/10"
										: line.type === "hunk"
											? "bg-th-tint/[0.05]"
											: ""
							}`}
						>
							{/* Line numbers - hidden when word wrap is enabled */}
							{!wordWrap &&
								(() => {
									const lineNum =
										line.type === "hunk"
											? null
											: line.newLineNum || line.oldLineNum || null;
									return (
										<div
											className={`shrink-0 text-right select-none border-r border-th-border px-1 min-w-[2rem] ${
												onCopyPrompt && lineNum
													? "cursor-pointer hover:text-th-text hover:bg-th-surface-active"
													: ""
											} ${lineNum && isLineSelected(lineNum) ? "bg-key/20 text-th-text" : "bg-th-surface/50 text-th-text-muted"}`}
											style={{ fontSize: gutterFontSize, lineHeight }}
											onClick={
												onCopyPrompt && lineNum
													? () => handleLineClick(lineNum)
													: undefined
											}
										>
											{line.type === "hunk"
												? "…"
												: toolName === "Write"
													? line.newLineNum
													: line.newLineNum || line.oldLineNum || ""}
										</div>
									);
								})()}

							{/* Indicator. It stays at the left edge when a long line is
							    scrolled sideways: in Mono and Phosphor the line's tint is
							    too faint to tell an addition from a removal by itself. */}
							<div className="sticky left-0 z-[1] w-4 shrink-0 bg-th-bg">
								<div
									className={`h-full text-center ${
										line.type === "add"
											? "text-th-success bg-th-success/15"
											: line.type === "remove"
												? "text-th-error bg-th-error/15"
												: "text-th-text-muted"
									}`}
									style={{ fontSize: gutterFontSize, lineHeight }}
								>
									{line.type === "add" ? "+" : line.type === "remove" ? "-" : ""}
								</div>
							</div>

							{/* Content */}
							<pre
								className={`flex-1 px-2 ${wordWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}
								style={{ fontSize: `${fontSize}px`, lineHeight }}
							>
								{highlightedMap?.has(i) ? (
									<span
										// biome-ignore lint/security/noDangerouslySetInnerHtml: highlight.js output already escaped
										dangerouslySetInnerHTML={{
											__html: highlightedMap.get(i) || "&nbsp;",
										}}
									/>
								) : (
									line.content || " "
								)}
							</pre>
						</div>
					))}
				</div>
			</div>

			{/* Prompt Composer */}
			{selection &&
				onCopyPrompt &&
				(() => {
					// Extract selected lines from diff (context + add lines with newLineNum in range)
					const selectedLines = diffLines
						.filter((l) => {
							const num = l.newLineNum || l.oldLineNum;
							return (
								num &&
								num >= selection.start &&
								num <= selection.end &&
								l.type !== "hunk"
							);
						})
						.map(
							(l) =>
								(l.type === "add" ? "+" : l.type === "remove" ? "-" : " ") +
								l.content,
						);

					return (
						<PromptComposer
							filePath={filePath || fileName || "unknown"}
							startLine={selection.start}
							endLine={selection.end}
							selectedCode={selectedLines.join("\n")}
							language={language}
							onSubmit={(text) => {
								onCopyPrompt(text);
								clearSelection();
							}}
							onClose={clearSelection}
						/>
					);
				})()}
		</div>
	);
}
