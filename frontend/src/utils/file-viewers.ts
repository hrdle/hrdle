import type { ViewerSummary } from "../../../shared/types";
import { storageKey } from "./app-storage";
import { isSensitivePath } from "./sensitive-files";

/**
 * Which viewer a file opens in: the built-in one unless a viewer from the
 * main's folder was chosen for files of its type. The choice is per browser,
 * like the viewer's text size.
 */

const KEY = storageKey("file-viewers");

/**
 * A file's type as the choice is remembered by: its extension, or its whole
 * name when it has none (`Dockerfile`, `Makefile`).
 */
export function fileTypeKey(path: string): string {
	const name = (path.split("/").pop() ?? path).toLowerCase();
	const ext = /\.([^.]+)$/.exec(name)?.[1];
	return ext && name !== `.${ext}` ? `.${ext}` : name;
}

/** The viewers that say they open this file. */
export function viewersFor(path: string, mimeType: string | undefined, viewers: ViewerSummary[]): ViewerSummary[] {
	const name = (path.split("/").pop() ?? path).toLowerCase();
	const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();
	return viewers.filter(
		(v) =>
			v.extensions.some((ext) => name.endsWith(`.${ext}`)) ||
			(!!mime && v.mimeTypes.some((m) => m === mime || (m.endsWith("/*") && mime.startsWith(m.slice(0, -1))))),
	);
}

function read(): Record<string, string> {
	try {
		const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

/** The viewer remembered for this file's type. Never for a file that may hold a secret. */
export function rememberedViewer(path: string): string | null {
	if (isSensitivePath(path)) return null;
	return read()[fileTypeKey(path)] ?? null;
}

/** Remember a viewer for this file's type, or the built-in one with null. Not for a sensitive file. */
export function rememberViewer(path: string, viewer: string | null): void {
	if (isSensitivePath(path)) return;
	const choices = read();
	const key = fileTypeKey(path);
	if (viewer) choices[key] = viewer;
	else delete choices[key];
	try {
		localStorage.setItem(KEY, JSON.stringify(choices));
	} catch {
		// Storage full or refused: the choice lasts as long as the file is open.
	}
}
