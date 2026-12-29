/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import {
	BarChart3,
	ChevronDown,
	ChevronLeft,
	Eye,
	EyeOff,
	FileText,
	MessageSquare,
	MoreHorizontal,
	RotateCw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
	FileChange,
	FileContent,
	FileInfo,
	GitFileChange,
} from "../../../../shared/types";
import { useAuthBlobUrl } from "../../hooks/useAuthBlobUrl";
import { useFileViewer } from "../../hooks/useFileViewer";
import { useFileViewers } from "../../hooks/useFileViewers";
import {
	type ListMode,
	type SelectedGitDiff,
	useViewHistory,
	type ViewHistoryState,
	type ViewMode,
} from "../../hooks/useViewHistory";
import { authFetch } from "../../services/api";
import {
	addRecentDir,
	expandPath,
	getBookmarks,
	getRecentDirs,
	homeOf,
	promptPathFor,
	toggleBookmark,
} from "../../utils/file-places";
import { rememberedViewer, rememberViewer, viewersFor } from "../../utils/file-viewers";
import { toHomeShortPath } from "../../utils/path";
import { isSensitivePath } from "../../utils/sensitive-files";
import { ChangesView } from "./ChangesView";
import { CreateMenu } from "./CreateMenu";
import { FileActionsSheet } from "./FileActionsSheet";
import { type ChangeKind, FileBrowser } from "./FileBrowser";
import { FileContentView } from "./FileContentView";
import { FileEditor } from "./FileEditor";
import { askBeforeLeaving } from "../../utils/leave-page";
import { DraftStore, isDirty } from "./editor-draft";
import { dropKeptDraft, keptDraftKey, moveKeptDrafts, readKeptDraft, writeKeptDraftsOnHide } from "./kept-drafts";
import { JumpSheet, type SessionPlace } from "./JumpSheet";
import { ViewerSettingsMenu } from "./ViewerSettingsMenu";
import { changeStats } from "./DiffViewer";
import { AgentChangeStrip, FileHeader, FileListBar, type FileMode, FileModeBar, FolderUnknown, KeptDraftStrip } from "./FileScreenBars";
import { ExternalViewer } from "./ExternalViewer";
import { OpenWithMenu } from "./OpenWithMenu";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ErrorBanner } from "../ui/ErrorBanner";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import type { BoardGroup } from "../../../../shared/board-groups";
import { Lamp } from "../Lamp";
import {
	getFileName,
	isHtmlFile,
	isImageFile,
	isMarkdownFile,
	isMediaFile,
	isModelFile,
} from "./file-types";

interface FileViewerProps {
	sessionWorkingDir: string;
	/** Peer that owns the files on disk. Unset / "local" → the Hub. */
	peerId?: string;
	/** That machine's name, when it is not the one the open session runs on. */
	machine?: string;
	/** The focused pane's Claude session, whose edits the changes list shows. */
	claudeSessionId?: string;
	onClose: () => void;
	/** A file to show, asked for from outside (a link in the chat); `seq` repeats the ask. */
	openFile?: { path: string; seq: number };
	onCopyPrompt?: (text: string) => void;
	hidden?: boolean;
	/** The session on screen is not known to be this viewer's: its place is kept, and nothing in it can be read or pressed. */
	waiting?: boolean;
	/** While waiting, once the session is listed with no directory: opens its machine's home instead. */
	onOpenHome?: () => Promise<void>;
	/** Beside the panes, which shrink to make room, rather than over them:
	 *  half the row, or its least when the dashboard sits beside it too. */
	docked?: "half" | "narrow";
	onShowSessions?: () => void;
	// Terminal-style toolbar props
	sessionName?: string;
	/** The open session's state, for its lamp beside the name. */
	sessionLamp?: BoardGroup;
	onShowConversation?: () => void;
	onShowDashboard?: () => void;
	/** The other sessions' directories on the same machine, offered as places to go. */
	sessionPlaces?: SessionPlace[];
}

/** A text file read whole, which the editor can save back. */
function isEditable(file: FileContent | null): file is FileContent {
	return (
		!!file &&
		file.encoding === "utf-8" &&
		!file.truncated &&
		!!file.hash &&
		!isImageFile(file.path) &&
		!isMediaFile(file.path) &&
		!isModelFile(file.path)
	);
}

function asFileInfo(file: FileContent): FileInfo {
	const name = getFileName(file.path);
	const dot = name.lastIndexOf(".");
	return {
		name,
		path: file.path,
		type: "file",
		size: file.size,
		modifiedAt: new Date().toISOString(),
		isHidden: name.startsWith("."),
		extension: dot > 0 ? name.slice(dot) : undefined,
	};
}

export function FileViewer({
	sessionWorkingDir,
	peerId,
	machine,
	claudeSessionId,
	onClose,
	openFile,
	onCopyPrompt,
	hidden,
	waiting = false,
	onOpenHome,
	docked,
	onShowSessions,
	sessionName,
	sessionLamp,
	onShowConversation,
	onShowDashboard,
	sessionPlaces = [],
}: FileViewerProps) {
	const { t, i18n } = useTranslation();
	const {
		currentPath,
		files,
		selectedFile,
		changes,
		gitChanges,
		gitBranch,
		isLoading,
		error,
		listDirectory,
		readFile,
		getChanges,
		getGitChanges,
		getGitDiff,
	} = useFileViewer(sessionWorkingDir, peerId, claudeSessionId);

	// Files API prefix that matches the peer (`/api/files` for local, the
	// `/api/peers/<id>/files` proxy for remote). Used for upload/download/raw
	// URLs that don't go through useFileViewer.
	const filesApiBase =
		peerId && peerId !== "local" ? `/api/peers/${peerId}/files` : "/api/files";

	const [viewMode, setViewMode] = useState<ViewMode>("browser");
	const [listMode, setListMode] = useState<ListMode>("browser");
	// Bumped by the reload button to force FileBrowser to refetch its
	// already-expanded subtrees (whose contents are otherwise cached forever).
	const [browserRefresh, setBrowserRefresh] = useState(0);
	const [previewMode, setPreviewMode] = useState(false);
	// The pick made while this file is open. For a file that may hold a secret
	// it is the only record, so it goes when another file is opened.
	const [pickedViewer, setPickedViewer] = useState<{ path: string; name: string | null } | null>(null);
	// Source asked for while a viewer is chosen; the viewer is the file's preview otherwise.
	const [sourceOverViewer, setSourceOverViewer] = useState(false);
	const { viewers, reload: reloadViewers } = useFileViewers();
	const openPath = selectedFile?.path;
	useEffect(() => {
		setSourceOverViewer(false);
		setPickedViewer((p) => (p?.path === openPath ? p : null));
	}, [openPath]);
	// The open file shown as the agent's change to it (the Diff segment).
	const [agentDiff, setAgentDiff] = useState(false);
	const [showHidden, setShowHidden] = useState(false);
	const [selectedChange, setSelectedChange] = useState<FileChange | null>(null);
	const [selectedGitDiff, setSelectedGitDiff] =
		useState<SelectedGitDiff | null>(null);
	const [uploading, setUploading] = useState(false);
	const [uploadMessage, setUploadMessage] = useState<{
		text: string;
		isError: boolean;
	} | null>(null);
	const uploadInputRef = useRef<HTMLInputElement>(null);

	// `<img src>` cannot send the Bearer auth header, so /files/raw 401s when
	// HRDLE_PASSWORD is set. Fetch the bytes via authFetch and present them as a
	// same-origin blob: URL instead. The STL viewer reads the same blob rather
	// than the URL, for the same reason. Video and audio play from the URL with a
	// ticket: a blob would download the whole file before the first frame.
	const rawUrl =
		selectedFile &&
		(isImageFile(selectedFile.path) ||
			isMediaFile(selectedFile.path) ||
			isModelFile(selectedFile.path))
			? `${filesApiBase}/raw?path=${encodeURIComponent(selectedFile.path)}&sessionWorkingDir=${encodeURIComponent(sessionWorkingDir)}`
			: null;
	const rawBlobUrl = useAuthBlobUrl(selectedFile && isMediaFile(selectedFile.path) ? null : rawUrl);

	// Scroll ratio to preserve scroll position across preview/source toggle
	const scrollRatioRef = useRef(0);
	const handleScrollRatioChange = useCallback((ratio: number) => {
		scrollRatioRef.current = ratio;
	}, []);
	const enablePreviewMode = useCallback(() => {
		setPreviewMode(true);
	}, []);

	const [editing, setEditing] = useState(false);
	// Set once leaving the editor can be asked about, further down.
	const holdBackRef = useRef<(prev: ViewHistoryState | null) => boolean>(() => false);
	// Back-navigation (history stack synced with window.history + Escape).
	const { pushToHistory, handleBack } = useViewHistory({
		onRestore: (prev) => {
			setViewMode(prev.viewMode);
			setListMode(prev.listMode);
			setSelectedChange(prev.selectedChange);
			setSelectedGitDiff(prev.selectedGitDiff);
			// Keep selectedFile around even when returning to browser view so the
			// FileBrowser can highlight the most recently opened file.
		},
		onClose,
		active: !hidden && !waiting,
		holdBack: (prev) => holdBackRef.current(prev),
		// Escape in the editor is the text's: an IME cancels with it.
		escapeGoesBack: !editing,
	});

	const handleUploadClick = useCallback(() => {
		uploadInputRef.current?.click();
	}, []);

	const handleUploadFiles = useCallback(
		async (e: React.ChangeEvent<HTMLInputElement>) => {
			const fileList = e.target.files;
			console.log(`[upload] files selected: ${fileList?.length ?? 0}`);
			if (!fileList || fileList.length === 0) return;

			setUploading(true);
			for (const f of Array.from(fileList)) {
				console.log(`[upload] ${f.name} (${f.size}B, ${f.type})`);
			}

			try {
				const formData = new FormData();
				formData.append("path", currentPath);
				formData.append("sessionWorkingDir", sessionWorkingDir);
				// Read files into Blobs first — on some mobile PWAs, the File reference
				// from input[type=file] goes stale before fetch can read it.
				for (const f of Array.from(fileList)) {
					const buf = await f.arrayBuffer();
					formData.append(
						"file",
						new Blob([buf], { type: f.type || "application/octet-stream" }),
						f.name,
					);
				}
				console.log("[upload] sending POST /api/files/upload");
				// authFetch attaches the Bearer token while letting the browser set
				// the multipart Content-Type itself. Plain fetch() would 401 whenever
				// HRDLE_PASSWORD is set.
				const res = await authFetch(
					`${filesApiBase}/upload`,
					{ method: "POST", body: formData },
					300_000,
				);
				console.log(`[upload] response: ${res.status}`);
				if (!res.ok) {
					const err = await res
						.json()
						.catch(() => ({ error: `${res.status}` }));
					setUploadMessage({
						text: t("files.uploadFailed", {
						error: err.error || res.statusText,
					}),
						isError: true,
					});
					return;
				}
				const result = await res.json().catch(() => null);
				const names =
					result?.files?.map((f: { name: string }) => f.name).join(", ") || "";
				setUploadMessage({
				text: t("files.uploaded", { names }),
				isError: false,
			});
				await listDirectory(currentPath);
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Unknown error";
				console.error(`[upload] error: ${msg}`, err);
				setUploadMessage({
				text: t("files.uploadFailed", { error: msg }),
				isError: true,
			});
			} finally {
				setUploading(false);
				if (uploadInputRef.current) uploadInputRef.current.value = "";
				// Auto-dismiss toast after 4s
				setTimeout(() => setUploadMessage(null), 4000);
			}
		},
		[currentPath, sessionWorkingDir, listDirectory],
	);

	const downloadPath = useCallback(async (path: string) => {
		const url = `${filesApiBase}/download?path=${encodeURIComponent(path)}&sessionWorkingDir=${encodeURIComponent(sessionWorkingDir)}`;
		// <a href> cannot send the Bearer header, so /files/download 401s when
		// HRDLE_PASSWORD is set. Fetch via authFetch, materialise into a blob,
		// and trigger the anchor against the object URL.
		try {
			const res = await authFetch(url, {}, 300_000);
			if (!res.ok) return;
			const cd = res.headers.get("content-disposition") ?? "";
			const dispMatch = cd.match(/filename\*?=(?:UTF-8''|")?([^";]+)"?/i);
			const fallback = path.split("/").pop() ?? "download";
			let filename = fallback;
			if (dispMatch?.[1]) {
				try {
					filename = decodeURIComponent(dispMatch[1]);
				} catch {
					filename = dispMatch[1];
				}
			}
			const blob = await res.blob();
			const objectUrl = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = objectUrl;
			a.download = filename;
			a.rel = "noopener";
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
		} catch {
			// best-effort download — surface nothing extra to the user
		}
	}, [sessionWorkingDir, filesApiBase]);
	const handleDownloadFile = useCallback(() => {
		if (selectedFile) void downloadPath(selectedFile.path);
	}, [selectedFile, downloadPath]);

	// Detect wide screen for two-pane layout
	const [isWideScreen, setIsWideScreen] = useState(
		() => window.innerWidth >= 768,
	);

	// Resizable left pane
	const [leftPaneWidth, setLeftPaneWidth] = useState(300);
	const isResizing = useRef(false);
	const containerRef = useRef<HTMLDivElement>(null);

	// The list beside the open file, rather than one after the other. Not
	// beside the panes: half a tablet's row leaves the file too narrow to read.
	const twoPane = isWideScreen && !docked;

	useEffect(() => {
		const handleResize = () => setIsWideScreen(window.innerWidth >= 768);
		window.addEventListener("resize", handleResize);
		return () => window.removeEventListener("resize", handleResize);
	}, []);

	// Handle pane resize
	const handleResizeStart = useCallback(
		(e: React.MouseEvent | React.TouchEvent) => {
			e.preventDefault();
			isResizing.current = true;
			document.body.style.cursor = "col-resize";
			document.body.style.userSelect = "none";
		},
		[],
	);

	useEffect(() => {
		const handleResizeMove = (e: MouseEvent | TouchEvent) => {
			if (!isResizing.current || !containerRef.current) return;

			const containerRect = containerRef.current.getBoundingClientRect();
			const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
			const newWidth = clientX - containerRect.left;

			// Clamp between min and max
			const clampedWidth = Math.max(
				200,
				Math.min(newWidth, containerRect.width - 300),
			);
			setLeftPaneWidth(clampedWidth);
		};

		const handleResizeEnd = () => {
			if (isResizing.current) {
				isResizing.current = false;
				document.body.style.cursor = "";
				document.body.style.userSelect = "";
			}
		};

		document.addEventListener("mousemove", handleResizeMove);
		document.addEventListener("mouseup", handleResizeEnd);
		document.addEventListener("touchmove", handleResizeMove);
		document.addEventListener("touchend", handleResizeEnd);

		return () => {
			document.removeEventListener("mousemove", handleResizeMove);
			document.removeEventListener("mouseup", handleResizeEnd);
			document.removeEventListener("touchmove", handleResizeMove);
			document.removeEventListener("touchend", handleResizeEnd);
		};
	}, []);

	// The server's home directory, which `~` stands for. Asked rather than read
	// off a path: a session may live outside home (`/tmp`), and a peer's home is
	// not this browser's to guess.
	const [serverHome, setServerHome] = useState<string | null>(null);
	useEffect(() => {
		let cancelled = false;
		authFetch(`${filesApiBase}/browse`)
			.then((res) => (res.ok ? res.json() : null))
			.then((data: { path?: string } | null) => {
				if (!cancelled && data?.path) setServerHome(data.path);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [filesApiBase]);
	const home = serverHome ?? homeOf(sessionWorkingDir) ?? homeOf(currentPath);
	const uniqueSessionPlaces = useMemo(() => {
		const seen = new Set<string>();
		return sessionPlaces.filter((p) => !seen.has(p.path) && seen.add(p.path));
	}, [sessionPlaces]);
	// Held here, not in the editor: the editor is drawn in a different place
	// on each side of the two-pane breakpoint and is remounted crossing it.
	const [draftStore] = useState(() => new DraftStore());
	const keptAs = isEditable(selectedFile) ? keptDraftKey(peerId, selectedFile.path) : null;
	const [keptDropped, setKeptDropped] = useState(0);
	// Read again when an edit ends, which may have left one or thrown it away.
	const kept = useMemo(() => {
		const found = keptAs ? readKeptDraft(keptAs) : null;
		return found && found.content !== selectedFile?.content ? found : null;
	}, [keptAs, selectedFile, editing, keptDropped]);
	const draft = draftStore.follow(selectedFile, editing && isEditable(selectedFile), keptAs, kept);
	useEffect(() => writeKeptDraftsOnHide(), []);
	// Saved, but the page went before it heard so. Left here, it would come
	// back as unsaved once the file moves on.
	useEffect(() => {
		if (keptAs && !editing && readKeptDraft(keptAs)?.content === selectedFile?.content) dropKeptDraft(keptAs);
	}, [keptAs, selectedFile, editing]);
	const [discardKept, setDiscardKept] = useState<string | null>(null);
	const [jumpOpen, setJumpOpen] = useState(false);
	const [menuTarget, setMenuTarget] = useState<FileInfo | null>(null);
	const [bookmarks, setBookmarks] = useState(getBookmarks);
	const [recentDirs, setRecentDirs] = useState(getRecentDirs);

	const showNotice = useCallback((text: string, isError = false) => {
		setUploadMessage({ text, isError });
		window.setTimeout(() => setUploadMessage(null), 4000);
	}, []);

	// What the agent did to each file, newest change per path. Read when the
	// viewer opens, not only on the changes tab, because the browser marks them.
	const latestChange = useMemo(() => {
		const map = new Map<string, FileChange>();
		for (const c of changes) {
			const prev = map.get(c.path);
			if (!prev || prev.timestamp < c.timestamp) map.set(c.path, c);
		}
		return map;
	}, [changes]);
	const changeKinds = useMemo(() => {
		const map = new Map<string, ChangeKind>();
		for (const c of changes) {
			if (c.toolName === "Write" && !map.has(c.path)) map.set(c.path, "created");
			else if (c.toolName === "Edit") map.set(c.path, "edited");
		}
		return map;
	}, [changes]);
	// The viewer stays mounted while hidden, so this runs each time it is shown.
	useEffect(() => {
		if (!hidden) void getChanges();
	}, [getChanges, hidden]);

	const refresh = useCallback(() => {
		void listDirectory(currentPath);
		void getChanges();
		setBrowserRefresh((n) => n + 1);
	}, [listDirectory, currentPath, getChanges]);

	/** `keepFile`: the list moves and the file beside it stays (two panes). */
	const navigate = useCallback(
		async (path: string, keepFile = false) => {
			setJumpOpen(false);
			setListMode("browser");
			if (!keepFile) setViewMode("browser");
			await listDirectory(path);
			setRecentDirs(addRecentDir(path));
		},
		[listDirectory],
	);

	const postJson = useCallback(
		async (endpoint: string, body: unknown): Promise<string | null> => {
			try {
				const res = await authFetch(`${filesApiBase}/${endpoint}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
				if (res.ok) return null;
				const data = await res.json().catch(() => ({}));
				if (res.status === 409) return t("files.alreadyExistsOrNotEmpty");
				return data.error || res.statusText;
			} catch (err) {
				return err instanceof Error ? err.message : String(err);
			}
		},
		[filesApiBase, t],
	);

	const renameEntry = useCallback(
		async (target: FileInfo, newName: string) => {
			const parent = target.path.slice(0, target.path.lastIndexOf("/")) || "/";
			const to = expandPath(newName, home, parent);
			const err = await postJson("rename", { from: target.path, to });
			if (err) return err;
			moveKeptDrafts(peerId, target.path, to);
			refresh();
			if (selectedFile?.path === target.path) void readFile(to);
			return null;
		},
		[home, postJson, refresh, selectedFile, readFile, peerId],
	);
	// The draft belongs to the path it was read from, and a new path starts a
	// new one: renaming the file being edited would drop unsaved text.
	const renameUnlessEditing = useCallback(
		async (target: FileInfo, newName: string) => {
			if (editing && selectedFile?.path === target.path && isDirty(draftStore.get())) {
				return t("files.saveFirst");
			}
			return renameEntry(target, newName);
		},
		[editing, selectedFile, draftStore, t, renameEntry],
	);
	const deleteEntry = useCallback(
		async (target: FileInfo) => {
			const err = await postJson("delete", { path: target.path });
			if (err) return err;
			refresh();
			const gone = keptDraftKey(peerId, target.path);
			if (gone) dropKeptDraft(gone);
			if (selectedFile?.path === target.path) {
				setEditing(false);
				setViewMode("browser");
			}
			return null;
		},
		[postJson, refresh, selectedFile, peerId],
	);

	const copyPath = useCallback(
		async (path: string) => {
			try {
				await navigator.clipboard.writeText(path);
				showNotice(t("files.pathCopied"));
			} catch {
				showNotice(t("files.copyFailed"), true);
			}
		},
		[showNotice, t],
	);

	const attachToChat = useCallback(
		(path: string) => onCopyPrompt?.(`${promptPathFor(path, sessionWorkingDir)} `),
		[onCopyPrompt, sessionWorkingDir],
	);

	const closeEditor = useCallback(() => {
		setEditing(false);
		if (selectedFile) void readFile(selectedFile.path);
	}, [selectedFile, readFile]);

	// A file opened for editing that turns out not to be editable text.
	useEffect(() => {
		if (editing && selectedFile && !isLoading && !isEditable(selectedFile)) {
			setEditing(false);
			showNotice(t("files.notEditable"), true);
		}
	}, [editing, selectedFile, isLoading, showNotice, t]);

	// Initialize
	useEffect(() => {
		listDirectory(sessionWorkingDir);
	}, [sessionWorkingDir, listDirectory]);

	// A row picked in the list beside an open editor (two panes): unsaved text
	// is kept by refusing, as it always was for a file.
	const leaveEditorForList = (): boolean => {
		if (!editing) return true;
		if (isDirty(draftStore.get())) {
			showNotice(t("files.saveFirst"), true);
			return false;
		}
		setEditing(false);
		return true;
	};

	// Handle file selection
	const handleSelectFile = useCallback(
		async (file: FileInfo) => {
			if (!leaveEditorForList()) return;
			pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
			await readFile(file.path);
			setViewMode("file");
			setPreviewMode(false);
			setAgentDiff(false);
			scrollRatioRef.current = 0;
		},
		[
			readFile,
			viewMode,
			listMode,
			selectedChange,
			selectedGitDiff,
			editing,
			draftStore,
			showNotice,
			t,
		],
	);

	const editFile = useCallback(
		async (file: FileInfo) => {
			if (selectedFile?.path !== file.path || viewMode !== "file") {
				await handleSelectFile(file);
			}
			setEditing(true);
		},
		[selectedFile, viewMode, handleSelectFile],
	);

	const createFile = useCallback(
		async (name: string) => {
			const path = expandPath(name, home, currentPath);
			const err = await postJson("write", { path, content: "", expectedHash: null });
			if (err) return err;
			refresh();
			await editFile({
				name: getFileName(path),
				path,
				type: "file",
				size: 0,
				modifiedAt: new Date().toISOString(),
				isHidden: getFileName(path).startsWith("."),
			});
			return null;
		},
		[home, currentPath, postJson, refresh, editFile],
	);

	const createFolder = useCallback(
		async (name: string) => {
			const err = await postJson("mkdir", { path: expandPath(name, home, currentPath) });
			if (err) return err;
			refresh();
			return null;
		},
		[home, currentPath, postJson, refresh],
	);

	// Handle changes tab - fetch both Claude and Git changes
	const handleShowChanges = useCallback(async () => {
		pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
		await Promise.all([getChanges(), getGitChanges()]);
		setListMode("changes");
		if (!twoPane) {
			setViewMode("changes");
		}
	}, [
		getChanges,
		getGitChanges,
		twoPane,
		viewMode,
		listMode,
		selectedChange,
		selectedGitDiff,
	]);

	// Handle browser tab
	const handleShowBrowser = useCallback(() => {
		pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
		setListMode("browser");
		if (!twoPane) {
			setViewMode("browser");
		}
	}, [twoPane, viewMode, listMode, selectedChange, selectedGitDiff]);

	// Handle change file click - show diff view (Claude changes)
	const handleChangeFileClick = useCallback(
		(change: FileChange) => {
			if (!leaveEditorForList()) return;
			pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
			setSelectedChange(change);
			setSelectedGitDiff(null);
			setViewMode("diff");
		},
		[viewMode, listMode, selectedChange, selectedGitDiff, editing],
	);

	// Handle git file click - fetch diff and show
	const handleGitFileClick = useCallback(
		async (change: GitFileChange) => {
			if (!leaveEditorForList()) return;
			pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
			const diff = await getGitDiff(change.path, change.staged);
			setSelectedGitDiff({ path: change.path, diff });
			setSelectedChange(null);
			setViewMode("diff");
		},
		[getGitDiff, viewMode, listMode, selectedChange, selectedGitDiff, editing],
	);

	// Handle open file from diff (wide screen)
	const handleOpenFileFromDiff = useCallback(async () => {
		const filePath =
			selectedChange?.path ||
			(selectedGitDiff ? `${sessionWorkingDir}/${selectedGitDiff.path}` : null);
		if (filePath) {
			pushToHistory({ viewMode, listMode, selectedChange, selectedGitDiff });
			await readFile(filePath);
			setSelectedChange(null);
			setSelectedGitDiff(null);
			setViewMode("file");
			setPreviewMode(false);
			setAgentDiff(false);
		}
	}, [
		selectedChange,
		selectedGitDiff,
		readFile,
		sessionWorkingDir,
		viewMode,
		listMode,
	]);

	// Current diff display name
	const currentDiffFileName =
		viewMode === "diff"
			? selectedChange
				? getFileName(selectedChange.path)
				: selectedGitDiff
					? getFileName(selectedGitDiff.path)
					: ""
			: "";
	const currentDiffDir =
		viewMode === "diff"
			? selectedChange
				? toHomeShortPath(dirOf(selectedChange.path))
				: selectedGitDiff
					? dirOf(selectedGitDiff.path)
					: ""
			: "";

	const editingNow = draft !== null;

	// Leaving the editor drops its draft, so unsaved text is asked about first.
	const [pendingLeave, setPendingLeave] = useState<{ next: () => void; toFile?: boolean } | null>(null);
	const leaveEditorThen = useCallback(
		(next: () => void) => {
			if (!editing) {
				next();
				return;
			}
			if (isDirty(draftStore.get())) {
				setPendingLeave({ next });
				return;
			}
			closeEditor();
			next();
		},
		[editing, draftStore, closeEditor],
	);
	useEffect(() => {
		if (!openFile) return;
		// Already being edited: read again it would be the same text, or, when
		// the read fails, none.
		if (editing && draftStore.get()?.path === openFile.path) {
			setViewMode("file");
			return;
		}
		const show = () => {
			setEditing(false);
			void readFile(openFile.path);
			setViewMode("file");
			setPreviewMode(false);
			setAgentDiff(false);
			scrollRatioRef.current = 0;
		};
		if (editing && isDirty(draftStore.get())) setPendingLeave({ next: show, toFile: true });
		else show();
	}, [openFile?.seq]);

	// Reloading the page drops the draft.
	useEffect(() => {
		if (editing) return askBeforeLeaving(() => isDirty(draftStore.get()));
	}, [editing, draftStore]);

	const goBack = useCallback(() => leaveEditorThen(handleBack), [leaveEditorThen, handleBack]);
	// A folder picked while editing: beside the file the list moves on its own;
	// otherwise the list replaces the file, which is leaving the editor.
	const goToFolder = (path: string) => {
		if (editing && twoPane) void navigate(path, true);
		else leaveEditorThen(() => void navigate(path));
	};
	// The system's back gesture, which arrives after the browser has moved.
	// A step that stays on the file keeps the editor, so only leaving it asks.
	holdBackRef.current = (prev) => {
		if (!editing || prev?.viewMode === "file") return false;
		if (!isDirty(draftStore.get())) {
			closeEditor();
			return false;
		}
		setPendingLeave({ next: handleBack });
		return true;
	};

	const fileChange = selectedFile ? latestChange.get(selectedFile.path) : undefined;
	const fileChangeStats = useMemo(
		() =>
			fileChange
				? changeStats(fileChange.oldContent, fileChange.newContent, fileChange.toolName)
				: undefined,
		[fileChange],
	);
	const fileViewers = useMemo(
		() => (selectedFile ? viewersFor(selectedFile.path, selectedFile.mimeType, viewers) : []),
		[selectedFile, viewers],
	);
	const sensitive = !!selectedFile && isSensitivePath(selectedFile.path);
	const chosenViewerName = !selectedFile
		? null
		: pickedViewer?.path === selectedFile.path
			? pickedViewer.name
			: rememberedViewer(selectedFile.path);
	const externalViewer = fileViewers.find((v) => v.name === chosenViewerName) ?? null;
	const chooseViewer = (name: string | null) => {
		if (!selectedFile) return;
		const path = selectedFile.path;
		rememberViewer(path, name);
		setPickedViewer({ path, name });
		if (name)
			leaveEditorThen(() => {
				setAgentDiff(false);
				setSourceOverViewer(false);
			});
	};
	const previewable =
		!!selectedFile && (isMarkdownFile(selectedFile.path) || isHtmlFile(selectedFile.path));
	const isText =
		!!selectedFile &&
		!isImageFile(selectedFile.path) &&
		!isMediaFile(selectedFile.path) &&
		!isModelFile(selectedFile.path);
	const fileModes = useMemo(() => {
		const modes: FileMode[] = [];
		// An image, a video or a model is its own preview.
		if (previewable || !isText || externalViewer) modes.push("preview");
		if (isText) modes.push("source");
		if (isEditable(selectedFile)) modes.push("edit");
		if (fileChange) modes.push("diff");
		return modes;
	}, [previewable, isText, selectedFile, fileChange, externalViewer]);
	const fileMode: FileMode = editingNow
		? "edit"
		: agentDiff && fileChange
			? "diff"
			: (externalViewer && !sourceOverViewer) || !isText || (previewable && previewMode)
				? "preview"
				: "source";
	const selectMode = useCallback(
		(mode: FileMode) => {
			if (mode === fileMode) return;
			if (mode === "edit") {
				setEditing(true);
				return;
			}
			leaveEditorThen(() => {
				setAgentDiff(mode === "diff");
				if (mode !== "diff") setPreviewMode(mode === "preview");
				if (mode !== "diff") setSourceOverViewer(mode === "source");
			});
		},
		[fileMode, leaveEditorThen],
	);

	const notices = (
		<>
			{error && <ErrorBanner title={error} className="mx-3 mt-2 shrink-0" />}
			{uploadMessage &&
				(uploadMessage.isError ? (
					<ErrorBanner title={uploadMessage.text} className="mx-3 mt-2 shrink-0" />
				) : (
					<div
						role="status"
						className="mx-3 mt-2 shrink-0 rounded-card border border-th-border bg-th-surface px-3.5 py-2.5 text-body text-th-text"
					>
						{uploadMessage.text}
					</div>
				))}
		</>
	);

	const uploadInput = (
		<input ref={uploadInputRef} type="file" multiple className="hidden" onChange={handleUploadFiles} />
	);

	/** Create and hidden files, for the folder on screen. */
	const folderTools = (placement: "up" | "down") => (
		<>
			<CreateMenu
				placement={placement}
				uploading={uploading}
				onNewFile={createFile}
				onNewFolder={createFolder}
				onUpload={handleUploadClick}
			/>
			<IconButton
				label={t("files.showHidden")}
				icon={showHidden ? <Eye /> : <EyeOff />}
				active={showHidden}
				onClick={() => setShowHidden(!showHidden)}
			/>
		</>
	);

	const fileBrowser = (
		<FileBrowser
			files={files}
			currentPath={currentPath}
			sessionWorkingDir={sessionWorkingDir}
			isLoading={isLoading}
			onSelectFile={handleSelectFile}
			showHidden={showHidden}
			selectedPath={selectedFile?.path}
			refreshSignal={browserRefresh}
			filesApiBase={filesApiBase}
			changeKinds={changeKinds}
			onEntryMenu={setMenuTarget}
			onNavigate={goToFolder}
			onOpenJump={() => setJumpOpen(true)}
			home={home}
			machine={machine}
		/>
	);

	const changesView = (selectable: boolean) => (
		<ChangesView
			claudeChanges={changes}
			gitChanges={gitChanges}
			gitBranch={gitBranch}
			isLoading={isLoading}
			onSelectClaudeChange={handleChangeFileClick}
			onSelectGitChange={handleGitFileClick}
			selectedPath={selectable ? selectedChange?.path || selectedGitDiff?.path : undefined}
		/>
	);

	const contentView = (asDiff: boolean) => (
		<FileContentView
			viewMode={asDiff ? "diff" : viewMode}
			selectedFile={selectedFile}
			selectedChange={asDiff && viewMode === "file" ? (fileChange ?? null) : selectedChange}
			selectedGitDiff={asDiff && viewMode === "file" ? null : selectedGitDiff}
			previewMode={previewMode}
			rawBlobUrl={rawBlobUrl}
			rawUrl={rawUrl}
			scrollRatio={scrollRatioRef.current}
			onScrollRatioChange={handleScrollRatioChange}
			onCopyPrompt={onCopyPrompt}
			onEnablePreview={enablePreviewMode}
			sessionWorkingDir={sessionWorkingDir}
			filesApiBase={filesApiBase}
			onDownload={handleDownloadFile}
		/>
	);

	/** The open file or diff: its header, how it is shown, and the file. */
	const fileScreen = (withBack: boolean) => {
		if (viewMode === "diff") {
			return (
				<div className="flex min-h-0 flex-1 flex-col">
					<FileHeader dir={currentDiffDir} machine={machine} name={currentDiffFileName} onBack={withBack ? goBack : undefined}>
						<Button onClick={handleOpenFileFromDiff}>{t("files.openFile")}</Button>
					</FileHeader>
					<div className="min-h-0 flex-1 overflow-hidden">{contentView(true)}</div>
				</div>
			);
		}
		if (viewMode !== "file" || !selectedFile) return null;
		return (
			<div className="flex min-h-0 flex-1 flex-col">
				<FileHeader
					dir={toHomeShortPath(dirOf(selectedFile.path))}
					machine={machine}
					name={getFileName(selectedFile.path)}
					onBack={withBack ? goBack : undefined}
				>
					<OpenWithMenu
						path={selectedFile.path}
						peerId={peerId}
						viewers={fileViewers}
						chosen={externalViewer?.name ?? null}
						sensitive={sensitive}
						onChoose={chooseViewer}
						onOpen={reloadViewers}
						onLeave={onClose}
					/>
					<IconButton
						label={t("files.moreActions")}
						icon={<MoreHorizontal />}
						onClick={() => setMenuTarget(asFileInfo(selectedFile))}
					/>
				</FileHeader>
				<FileModeBar modes={fileModes} mode={fileMode} onChange={selectMode} diffStats={fileChangeStats}>
					{isText && <ViewerSettingsMenu fileName={getFileName(selectedFile.path)} placement="down" />}
				</FileModeBar>
				{kept && keptAs && !editingNow && (
					<KeptDraftStrip
						at={kept.at}
						lang={i18n.language}
						onContinue={() => selectMode("edit")}
						onDiscard={() => setDiscardKept(keptAs)}
					/>
				)}
				{/* Not while editing: the text needs the height, and Diff is a segment. */}
				{fileChange && !editingNow && (
					<AgentChangeStrip
						change={fileChange}
						lang={i18n.language}
						onShowDiff={fileMode === "diff" ? undefined : () => selectMode("diff")}
					/>
				)}
				<div className="min-h-0 flex-1 overflow-hidden border-t border-th-border-dim">
					{draft ? (
						<FileEditor key={draft.session} store={draftStore} filesApiBase={filesApiBase} machine={machine} />
					) : externalViewer && fileMode === "preview" ? (
						// A frame of its own for each file: a script in a file the viewer
						// drew would otherwise be there when the next one is handed over.
						<ExternalViewer
							key={`${filesApiBase} ${selectedFile.path}`}
							viewer={externalViewer}
							file={selectedFile}
							filesApiBase={filesApiBase}
							sessionWorkingDir={sessionWorkingDir}
						/>
					) : (
						contentView(fileMode === "diff")
					)}
				</div>
			</div>
		);
	};

	const listView = viewMode === "browser" || viewMode === "changes";

	const listBar = (placement: "up" | "down", withBack: boolean, withReload: boolean, withClose = true) => (
		<FileListBar
			listMode={twoPane ? listMode : viewMode === "changes" ? "changes" : "browser"}
			onShowBrowser={handleShowBrowser}
			onShowChanges={handleShowChanges}
			changesCount={latestChange.size}
			onBack={withBack ? goBack : undefined}
			onClose={withClose ? onClose : undefined}
		>
			{(twoPane ? listMode === "browser" : viewMode === "browser") && folderTools(placement)}
			{withReload && <IconButton label={t("files.reload")} icon={<RotateCw />} onClick={refresh} />}
		</FileListBar>
	);

	/** A phone's header over the list, as a pane's is: where this is, and back
	 *  out of it. What to do with the list is at the bottom, under the thumb. */
	const phoneHeader = (
		<div className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-th-border bg-th-bg px-1.5">
			<IconButton label={t("files.backToSession")} icon={<ChevronLeft />} onClick={onClose} />
			<Lamp variant="single" state={sessionLamp ?? "idle"} />
			<div className="min-w-0 flex-1 pl-1">
				<div className="truncate text-title font-semibold leading-tight text-th-text">{sessionName || "-"}</div>
				<div className="truncate text-caption leading-tight text-th-text-muted">
					{[t("files.title"), t(`board.${sessionLamp ?? "idle"}`)].join(" · ")}
				</div>
			</div>
			{onShowConversation && (
				<IconButton label={t("files.showChat")} icon={<MessageSquare />} onClick={onShowConversation} />
			)}
		</div>
	);

	/** The open session and the other screens, as the terminal's toolbar has them. */
	const sessionBar = (
		<div className="flex items-center gap-1 px-1 py-0.5">
			<button
				type="button"
				onClick={onShowSessions}
				className="flex min-h-tap min-w-0 items-center gap-2 rounded-control px-2.5 transition-colors hover:bg-th-surface-hover active:bg-th-surface-active"
			>
				<Lamp state={sessionLamp ?? "idle"} label={t(`board.${sessionLamp ?? "idle"}`)} />
				<span className="max-w-[200px] truncate text-body font-medium text-th-text">{sessionName || "-"}</span>
				<ChevronDown className="h-3 w-3 shrink-0 text-th-text-muted" />
			</button>
			<span className="flex-1" />
			{onShowConversation && (
				<IconButton label={t("files.showChat")} icon={<MessageSquare />} onClick={onShowConversation} />
			)}
			<IconButton label={t("files.file")} icon={<FileText />} active onClick={onClose} />
			{onShowDashboard && (
				<IconButton label={t("dashboard.title")} icon={<BarChart3 />} onClick={onShowDashboard} />
			)}
			<IconButton label={t("files.reload")} icon={<RotateCw />} onClick={refresh} />
		</div>
	);

	const sheets = (
		<>
			{pendingLeave && (
				<Dialog
					title={t("files.editDiscardAsk")}
					confirmLabel={t("files.editDiscard")}
					cancelLabel={t("files.editKeepEditing")}
					danger
					onClose={() => setPendingLeave(null)}
					onConfirm={() => {
						const { next, toFile } = pendingLeave;
						setPendingLeave(null);
						draftStore.discard();
						// Another file is read next, and this one's answer could come after it.
						if (!toFile) closeEditor();
						next();
					}}
				/>
			)}
			{discardKept && (
				<Dialog
					title={t("files.editDiscardAsk")}
					confirmLabel={t("files.editDiscard")}
					cancelLabel={t("common.cancel")}
					danger
					onClose={() => setDiscardKept(null)}
					onConfirm={() => {
						dropKeptDraft(discardKept);
						setDiscardKept(null);
						setKeptDropped((n) => n + 1);
					}}
				/>
			)}
			{jumpOpen && (
				<JumpSheet
					currentPath={currentPath}
					workingDir={sessionWorkingDir}
					otherSessions={uniqueSessionPlaces}
					home={home}
					bookmarks={bookmarks}
					recent={recentDirs}
					filesApiBase={filesApiBase}
					onNavigate={goToFolder}
					onClose={() => setJumpOpen(false)}
				/>
			)}
			{menuTarget && (
				<FileActionsSheet
					target={menuTarget}
					machine={machine}
					editable={
						menuTarget.type !== "directory" &&
						!isImageFile(menuTarget.path) &&
						!isMediaFile(menuTarget.path) &&
						!isModelFile(menuTarget.path)
					}
					bookmarked={bookmarks.includes(menuTarget.path)}
					onAttach={onCopyPrompt ? () => attachToChat(menuTarget.path) : undefined}
					onEdit={() => void editFile(menuTarget)}
					onOpenDir={() => goToFolder(menuTarget.path)}
					onCopyPath={() => void copyPath(menuTarget.path)}
					onDownload={() => void downloadPath(menuTarget.path)}
					onToggleBookmark={() => setBookmarks(toggleBookmark(menuTarget.path))}
					onRename={(name) => renameUnlessEditing(menuTarget, name)}
					onDelete={() => deleteEntry(menuTarget)}
					onClose={() => setMenuTarget(null)}
				/>
			)}
		</>
	);

	// The list beside the file: a wide screen of its own (a phone turned on
	// its side, which has the whole screen).
	if (twoPane) {
		return (
			<div className={`fixed inset-0 z-50 flex ${hidden ? "hidden" : ""}`}>
				<div className="flex h-full w-full flex-col overflow-hidden bg-th-bg">
					{/* A phone on its side is under 400px tall: the editor takes the
					    bars' height, as it takes the footer's upright. */}
					{!editingNow && (
						<div className="border-b border-th-border-dim">
							{sessionBar}
							{listBar("down", true, false)}
						</div>
					)}
					{notices}
					{uploadInput}
					<div ref={containerRef} className="flex flex-1 overflow-hidden">
						<div className="flex shrink-0 flex-col overflow-hidden" style={{ width: leftPaneWidth }}>
							{listMode === "browser" ? fileBrowser : changesView(true)}
						</div>
						<div
							className="w-1 shrink-0 cursor-col-resize touch-none bg-th-border-dim transition-colors hover:bg-th-text-faint"
							onMouseDown={handleResizeStart}
							onTouchStart={handleResizeStart}
						/>
						<div className="flex flex-1 flex-col overflow-hidden">
							{hasContentView(viewMode) ? (
								fileScreen(false)
							) : (
								<div className="flex flex-1 items-center justify-center text-th-text-muted">
									<div className="text-center">
										<FileText className="mx-auto mb-2 h-12 w-12" strokeWidth={1.5} />
										<div>{t("files.selectFile")}</div>
									</div>
								</div>
							)}
						</div>
					</div>
				</div>
				{sheets}
			</div>
		);
	}

	// One thing at a time: the list, then the file. Beside a tablet's panes the
	// bars are at the top, under the app's header, which has the session and
	// the other screens; a phone keeps them at the bottom, under the thumb.
	return (
		<div
			className={`${
				docked
					? `relative flex h-full ${docked === "half" ? "w-1/2" : "w-[360px]"} min-w-[360px] shrink border-l border-th-border`
					: "fixed inset-0 z-50 flex"
			} ${hidden ? "hidden" : ""} ${waiting ? "invisible" : ""}`}
			data-file-viewer={docked ? "docked" : undefined}
			// Beside the panes it makes the room for a field's keyboard itself.
			data-kb-region={docked ? "" : undefined}
		>
			{waiting && (
				<div aria-busy={!onOpenHome} className="visible absolute inset-0 z-10 flex items-center justify-center bg-th-bg">
					{onOpenHome ? <FolderUnknown onOpenHome={onOpenHome} /> : <Spinner label={t("common.loading")} />}
				</div>
			)}
			<div className="flex h-full w-full flex-col overflow-hidden bg-th-bg">
				{docked && listView && <div className="border-b border-th-border-dim">{listBar("down", false, true)}</div>}
				{!docked && listView && phoneHeader}
				{notices}
				{uploadInput}
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					{/* Kept mounted across views so the list's scroll position
					    survives opening a file and coming back. */}
					<div className={viewMode === "browser" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>{fileBrowser}</div>
					{viewMode === "changes" && changesView(false)}
					{fileScreen(true)}
				</div>
				{!docked && listView && (
					<div className="border-t border-th-border-dim bg-th-bg">{listBar("up", false, true, false)}</div>
				)}
			</div>
			{sheets}
		</div>
	);
}

function hasContentView(viewMode: ViewMode): boolean {
	return viewMode === "file" || viewMode === "diff";
}

function dirOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash > 0 ? path.slice(0, slash) : slash === 0 ? "/" : "";
}
