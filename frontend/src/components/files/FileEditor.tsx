import { AlertTriangle, Redo2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { FileContent } from "../../../../shared/types";
import { useViewerSettings } from "../../hooks/useViewerSettings";
import { authFetch } from "../../services/api";
import { DiffViewer } from "./DiffViewer";
import {
	type DiskVersion,
	type DraftStore,
	type EditorDraft,
	isDirty,
	withDisk,
	withDiskTaken,
	withSaved,
} from "./editor-draft";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/ErrorBanner";
import { getFileName } from "./file-types";

interface FileEditorProps {
	/** The edit in progress, held by the viewer so it outlives this editor. */
	store: DraftStore;
	filesApiBase: string;
	/** The machine the file is on, when that is not the open session's. */
	machine?: string;
}

interface DraftEditorProps extends FileEditorProps {
	draft: EditorDraft;
}

const POLL_MS = 4000;

/** Keys a phone keyboard buries behind two or three shifts. */
const KEY_ROW = ["\t", "{", "}", "(", ")", "[", "]", "<", ">", ";", ":", "=", '"', "'", "`", "/", "\\", "|", "&", "!", "-", "_", "$", "#"];

/** One key of the row: what a phone keyboard buries, at a finger's size. */
const KEY_CLASS =
	"flex h-tap min-w-tap shrink-0 items-center justify-center rounded-control border border-th-border bg-th-bg text-th-text active:bg-th-surface-active";

function isCoarsePointer(): boolean {
	try {
		return window.matchMedia("(pointer: coarse)").matches;
	} catch {
		return false;
	}
}

async function readDisk(
	filesApiBase: string,
	path: string,
): Promise<DiskVersion | "unreadable"> {
	const res = await authFetch(
		`${filesApiBase}/read?${new URLSearchParams({ path })}`,
	);
	if (res.status === 404) return { hash: null, content: "" };
	if (!res.ok) return "unreadable";
	const data = (await res.json()) as { file: FileContent };
	if (data.file.encoding !== "utf-8" || !data.file.hash) return "unreadable";
	return { hash: data.file.hash, content: data.file.content };
}

/**
 * A text file being edited, on a phone or a tablet.
 *
 * A plain textarea rather than a code editor library: what is typed here is
 * mostly Japanese through an IME, and a textarea is the one surface every
 * mobile IME composes into without dropped or doubled characters. Line numbers
 * come from a copy of the text laid out behind it at the same width, one row
 * per line, so a wrapped line keeps its number beside its first row.
 *
 * The agent works on the same files. The file is re-read while it is open,
 * and a save carries the hash it was read with, so a change made in between
 * is shown rather than overwritten.
 */
export function FileEditor(props: FileEditorProps) {
	const draft = useSyncExternalStore(props.store.subscribe, props.store.get);
	return draft ? <DraftEditor {...props} draft={draft} /> : null;
}

function DraftEditor({ store, draft, filesApiBase, machine }: DraftEditorProps) {
	const { t } = useTranslation();
	const { session, path, content, baseHash, disk, saving, saveError } = draft;
	const update = useCallback(
		(fn: (d: EditorDraft) => EditorDraft) => store.update(session, fn),
		[store, session],
	);
	const fileName = getFileName(path);
	const { fontSize, wordWrap } = useViewerSettings(fileName);
	const [caretLine, setCaretLine] = useState(0);
	const [showDiff, setShowDiff] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const coarse = useMemo(isCoarsePointer, []);

	const dirty = isDirty(draft);
	const lines = useMemo(() => content.split("\n"), [content]);
	const lineHeight = Math.round(fontSize * 1.5);
	const gutterWidth = `${String(lines.length).length + 1.5}ch`;

	// Watch the file on disk while it is open.
	useEffect(() => {
		let stopped = false;
		const tick = async () => {
			if (document.visibilityState !== "visible") return;
			const readAgainst = store.get()?.baseHash ?? null;
			try {
				const now = await readDisk(filesApiBase, path);
				if (stopped || now === "unreadable") return;
				update((d) => withDisk(d, now, readAgainst));
			} catch {
				/* a missed poll is caught by the next one, or by the save */
			}
		};
		const id = window.setInterval(tick, POLL_MS);
		return () => {
			stopped = true;
			window.clearInterval(id);
		};
	}, [filesApiBase, path, store, update]);

	const updateCaret = useCallback(() => {
		const ta = textareaRef.current;
		if (!ta) return;
		const before = ta.value.slice(0, ta.selectionStart);
		let n = 0;
		for (let i = 0; i < before.length; i++) if (before[i] === "\n") n++;
		setCaretLine(n);
	}, []);

	const save = useCallback(
		async (expectedHash: string | null) => {
			update((d) => ({ ...d, saving: true, saveError: null }));
			try {
				const res = await authFetch(`${filesApiBase}/write`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ path, content, expectedHash }),
				});
				if (res.status === 409) {
					const now = await readDisk(filesApiBase, path);
					if (now !== "unreadable") update((d) => ({ ...d, disk: now }));
					return;
				}
				if (!res.ok) {
					const data = await res.json().catch(() => ({}));
					const error: string = data.error || res.statusText;
					update((d) => ({ ...d, saveError: error }));
					return;
				}
				const data = (await res.json()) as { hash: string };
				update((d) => withSaved(d, content, data.hash));
				setShowDiff(false);
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				update((d) => ({ ...d, saveError: error }));
			} finally {
				update((d) => (d.saving ? { ...d, saving: false } : d));
			}
		},
		[filesApiBase, path, content, update],
	);

	const takeDisk = useCallback(() => {
		update(withDiskTaken);
		setShowDiff(false);
	}, [update]);

	// execCommand keeps the textarea's own undo stack, which setting the value
	// from React would throw away.
	const insert = useCallback((text: string) => {
		textareaRef.current?.focus();
		document.execCommand("insertText", false, text);
	}, []);

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return;
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
			e.preventDefault();
			if (dirty && !saving) void save(baseHash);
			return;
		}
		if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			insert("\t");
		}
	};

	const textStyle: React.CSSProperties = {
		fontSize: `${fontSize}px`,
		lineHeight: `${lineHeight}px`,
		tabSize: 4,
		whiteSpace: wordWrap ? "pre-wrap" : "pre",
		wordBreak: wordWrap ? "break-all" : "normal",
		overflowWrap: wordWrap ? "anywhere" : "normal",
	};

	return (
		<div className="flex h-full flex-col bg-th-bg" data-testid="file-editor">
			{disk && (
				<div
					className="flex flex-wrap items-center gap-2 border-b border-th-border bg-th-surface px-3 py-1.5"
					data-testid="file-editor-conflict"
				>
					<AlertTriangle className="h-4 w-4 shrink-0 text-th-text" aria-hidden="true" />
					<span className="min-w-[12rem] flex-1 py-1 text-body font-semibold text-th-text">
						{machine
							? t(disk.hash === null ? "files.editConflictDeletedOn" : "files.editConflictOn", { machine })
							: t(disk.hash === null ? "files.editConflictDeleted" : "files.editConflict")}
					</span>
					<div className="flex flex-wrap gap-2">
						{disk.hash !== null && (
							<Button aria-pressed={showDiff} onClick={() => setShowDiff((v) => !v)}>
								{showDiff ? t("files.editHideDiff") : t("files.editShowDiff")}
							</Button>
						)}
						{disk.hash !== null && <Button onClick={takeDisk}>{t("files.editTakeDisk")}</Button>}
						<Button variant="danger" onClick={() => void save(disk.hash)}>
							{t("files.editOverwrite")}
						</Button>
					</div>
				</div>
			)}

			{saveError && (
				<ErrorBanner
					title={t("files.editSaveFailed", { error: saveError })}
					className="mx-3 my-2 shrink-0"
				/>
			)}

			{showDiff && disk ? (
				<div className="min-h-0 flex-1 overflow-hidden">
					<DiffViewer
						oldContent={disk.content}
						newContent={content}
						fileName={fileName}
						filePath={path}
					/>
				</div>
			) : (
				<div className="min-h-0 flex-1 overflow-auto" data-keeps-keyboard data-no-swipe-room>
					<div className={`relative flex py-2 ${wordWrap ? "" : "min-w-fit"}`}>
						<div
							aria-hidden="true"
							className="shrink-0 select-none text-right font-mono text-th-text-faint"
							style={{ width: gutterWidth, fontSize: `${Math.max(10, fontSize - 2)}px` }}
						/>
						<div className="relative min-w-0 flex-1">
							<div aria-hidden="true" className="font-mono text-transparent">
								{lines.map((line, i) => (
									<div
										// biome-ignore lint/suspicious/noArrayIndexKey: a row is its line number
										key={i}
										className="relative px-2"
										style={{
											...textStyle,
											minHeight: `${lineHeight}px`,
											background: i === caretLine ? "var(--color-surface-hover)" : undefined,
										}}
									>
										<span
											className="absolute top-0 select-none pr-2 text-right font-mono"
											style={{
												right: "100%",
												width: gutterWidth,
												color: i === caretLine ? "var(--color-text-secondary)" : "var(--color-text-faint)",
												fontSize: `${Math.max(10, fontSize - 2)}px`,
											}}
										>
											{i + 1}
										</span>
										{line || "​"}
									</div>
								))}
							</div>
							<textarea
								ref={textareaRef}
								value={content}
								onChange={(e) => {
									const value = e.target.value;
									update((d) => ({ ...d, content: value }));
									updateCaret();
								}}
								onSelect={updateCaret}
								onKeyDown={onKeyDown}
								spellCheck={false}
								autoCapitalize="off"
								autoCorrect="off"
								autoComplete="off"
								aria-label={fileName}
								className="absolute inset-0 h-full w-full resize-none overflow-hidden bg-transparent px-2 font-mono text-th-text caret-th-text outline-none"
								style={textStyle}
							/>
						</div>
					</div>
				</div>
			)}

			{coarse && !showDiff && (
				<div className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-th-border bg-th-surface px-2 py-2">
					<button
						type="button"
						aria-label={t("files.editUndo")}
						title={t("files.editUndo")}
						onPointerDown={(e) => e.preventDefault()}
						onClick={() => {
							textareaRef.current?.focus();
							document.execCommand("undo");
						}}
						className={KEY_CLASS}
					>
						<Undo2 className="h-[18px] w-[18px]" />
					</button>
					<button
						type="button"
						aria-label={t("files.editRedo")}
						title={t("files.editRedo")}
						onPointerDown={(e) => e.preventDefault()}
						onClick={() => {
							textareaRef.current?.focus();
							document.execCommand("redo");
						}}
						className={KEY_CLASS}
					>
						<Redo2 className="h-[18px] w-[18px]" />
					</button>
					{KEY_ROW.map((k) => (
						<button
							key={k}
							type="button"
							onPointerDown={(e) => e.preventDefault()}
							onClick={() => insert(k)}
							className={`${KEY_CLASS} px-2.5 font-mono text-body`}
						>
							{k === "\t" ? "Tab" : k}
						</button>
					))}
				</div>
			)}

			<div
				className={`flex shrink-0 items-center gap-3 bg-th-surface py-2 pr-2 pl-4 ${coarse && !showDiff ? "" : "border-t border-th-border"}`}
			>
				<span className="flex min-w-0 flex-1 items-center gap-2 text-body text-th-text-secondary" aria-live="polite">
					{dirty && !saving && <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-th-text" />}
					<span className="truncate">
						{saving
							? t("files.editSaving")
							: dirty
								? t("files.editUnsaved")
								: machine
									? t("files.editSavedOn", { machine })
									: t("files.editSaved")}
					</span>
				</span>
				<Button
					variant="primary"
					onClick={() => void save(baseHash)}
					disabled={!dirty || saving}
					className="px-6"
				>
					{t("files.editSave")}
				</Button>
			</div>
		</div>
	);
}
