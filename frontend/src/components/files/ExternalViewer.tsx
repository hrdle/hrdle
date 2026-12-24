import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type FileContent,
	VIEWER_FILE_MESSAGE,
	VIEWER_READY_MESSAGE,
	type ViewerFileMessage,
	type ViewerOpenResponse,
	type ViewerSummary,
} from "../../../../shared/types";
import { useTheme } from "../../hooks/useTheme";
import { API_BASE, authFetch } from "../../services/api";
import { getFileName } from "./file-types";

/** Beyond this the file is not handed over: a phone holds it twice while it is. */
const MAX_BYTES = 64 * 1024 * 1024;

class TooLargeError extends Error {}

function frameOrigin(): string {
	return new URL(API_BASE || window.location.origin, window.location.href).origin;
}

function readTheme(scheme: "light" | "dark"): ViewerFileMessage["theme"] {
	const style = getComputedStyle(document.documentElement);
	const v = (name: string) => style.getPropertyValue(name).trim();
	return {
		scheme,
		colors: {
			background: v("--color-th-bg"),
			surface: v("--color-th-surface"),
			text: v("--color-th-text"),
			muted: v("--color-th-text-muted"),
			border: v("--color-th-border"),
			accent: v("--color-th-brand"),
		},
	};
}

/**
 * The file whole, as text when the read already has it all, else as its bytes.
 * The read takes every text for UTF-8, and U+FFFD is where it was not: the
 * viewer can still decode the bytes, but not undo the replacement.
 */
async function fileBody(
	file: FileContent,
	filesApiBase: string,
	sessionWorkingDir: string,
): Promise<{ text: string } | { bytes: ArrayBuffer }> {
	const whole = file.encoding === "utf-8" && !file.truncated && (file.content.length > 0 || file.size === 0);
	if (whole && !file.content.includes("\uFFFD")) {
		return { text: file.content };
	}
	if (file.size > MAX_BYTES) throw new TooLargeError();
	const res = await authFetch(
		`${API_BASE}${filesApiBase}/raw?path=${encodeURIComponent(file.path)}&sessionWorkingDir=${encodeURIComponent(sessionWorkingDir)}`,
		{},
		60_000,
	);
	if (!res.ok) throw new Error(`raw ${res.status}`);
	return { bytes: await res.arrayBuffer() };
}

/**
 * A file drawn by a viewer the main wrote. The page is framed from this
 * server (`services/viewers/viewer-frame.ts` on the server says what its
 * frame stops and what it does not) and the file is posted to it: the
 * viewer reads nothing itself.
 *
 * Mounted once per file, never moved on to another: what a file's own script
 * leaves in the frame must not meet the next file.
 */
export function ExternalViewer({
	viewer,
	file,
	filesApiBase,
	sessionWorkingDir,
}: {
	viewer: ViewerSummary;
	file: FileContent;
	filesApiBase: string;
	sessionWorkingDir: string;
}) {
	const { t } = useTranslation();
	const { theme, scheme } = useTheme();
	const frameRef = useRef<HTMLIFrameElement>(null);
	const [src, setSrc] = useState<string | null>(null);
	const [viewerFailed, setViewerFailed] = useState(false);
	const [fileFailed, setFileFailed] = useState<"unreadable" | "too-large" | null>(null);
	const bodyRef = useRef<{ text: string } | { bytes: ArrayBuffer } | null>(null);
	const loadedRef = useRef(false);
	// A viewer sends `viewer:ready` when its listener is up, which may be after
	// the send on load. The first one per page and file is answered; more are
	// not, since every send copies the bytes.
	const answeredReadyRef = useRef(false);

	const viewerWindow = useCallback((): Window | null => {
		try {
			return frameRef.current?.contentWindow?.frames[0] ?? null;
		} catch {
			// The wrapper is another origin, where asking for a frame it does not
			// have throws, and it has none until it has drawn the viewer's.
			return null;
		}
	}, []);

	const send = useCallback(() => {
		const target = viewerWindow();
		const body = bodyRef.current;
		if (!target || !body || !loadedRef.current) return;
		const bytes = "bytes" in body ? body.bytes.slice(0) : undefined;
		const message: ViewerFileMessage = {
			type: VIEWER_FILE_MESSAGE,
			file: {
				name: getFileName(file.path),
				path: file.path,
				mimeType: file.mimeType,
				size: file.size,
				...("text" in body ? { text: body.text } : { bytes }),
			},
			theme: readTheme(scheme),
		};
		target.postMessage(message, "*", bytes ? [bytes] : []);
	}, [viewerWindow, file.path, file.mimeType, file.size, scheme]);

	useEffect(() => {
		let cancelled = false;
		setSrc(null);
		setViewerFailed(false);
		loadedRef.current = false;
		authFetch(
			`${API_BASE}/api/main/viewers/${encodeURIComponent(viewer.name)}/open?origin=${encodeURIComponent(frameOrigin())}`,
		)
			.then(async (res) => {
				if (!res.ok) throw new Error(`open ${res.status}`);
				const { url } = (await res.json()) as ViewerOpenResponse;
				if (!cancelled) setSrc(`${API_BASE}${url}`);
			})
			.catch(() => {
				if (!cancelled) setViewerFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [viewer.name]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `send` changes with the theme, which re-sends below without reading the file again.
	useEffect(() => {
		let cancelled = false;
		bodyRef.current = null;
		// The same file read again may be one that can be handed over.
		setFileFailed(null);
		answeredReadyRef.current = false;
		fileBody(file, filesApiBase, sessionWorkingDir)
			.then((body) => {
				if (cancelled) return;
				bodyRef.current = body;
				send();
			})
			.catch((err) => {
				if (!cancelled) setFileFailed(err instanceof TooLargeError ? "too-large" : "unreadable");
			});
		return () => {
			cancelled = true;
		};
	}, [file, filesApiBase, sessionWorkingDir]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `theme` is the trigger; its colours are read off the page.
	useEffect(() => {
		send();
	}, [send, theme]);

	useEffect(() => {
		const onMessage = (e: MessageEvent) => {
			if (!e.source || e.source !== viewerWindow()) return;
			if ((e.data as { type?: unknown })?.type !== VIEWER_READY_MESSAGE || answeredReadyRef.current) return;
			answeredReadyRef.current = true;
			send();
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [send, viewerWindow]);

	if (viewerFailed || fileFailed) {
		return (
			<div className="flex h-full items-center justify-center p-6 text-center text-body text-th-text-muted">
				{!viewerFailed && fileFailed === "too-large"
					? t("files.viewerTooLarge", { name: viewer.title, limit: MAX_BYTES / 1024 / 1024 })
					: t("files.viewerFailed", { name: viewer.title })}
			</div>
		);
	}

	return (
		<div className="h-full bg-th-bg" data-testid="external-viewer">
			{src && (
				<iframe
					ref={frameRef}
					src={src}
					sandbox="allow-scripts"
					referrerPolicy="no-referrer"
					title={viewer.title}
					style={{ colorScheme: scheme }}
					className="block h-full w-full border-0"
					onLoad={() => {
						loadedRef.current = true;
						answeredReadyRef.current = false;
						send();
					}}
				/>
			)}
		</div>
	);
}
