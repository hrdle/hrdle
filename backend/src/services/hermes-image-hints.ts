/**
 * The image notes Hermes writes into a prompt that carried images: a trailing
 * block of `[Image attached at: <path>]` lines (one per local image) and
 * `[screenshot]` lines (one per inline paste), and, for an image a client sent
 * by path, a leading `[User attached image: <name>]` line.
 *
 * Mirrors `agent/image_routing.py::split_image_notes` and the TUI's
 * `ui-tui/src/lib/imageNotes.ts`; keep the three in step. Hermes strips these
 * when it draws the turn - hrdle reads the stored transcript instead, so it has
 * to strip them itself or the raw paths show as the person's words.
 */

const ATTACHED_AT_LINE = /^\[Image attached(?: at)?: (.+)\]$/;
const SCREENSHOT_LINE = /^\[screenshot\]$/;
const USER_ATTACHED_LINE = /^\[User attached image: (.+)\]$/;

/** Extensions Hermes's image routing writes, mapped to the type to serve them as. */
const MEDIA_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
};

/** The media type for an image path, or undefined when it is not one we serve. */
export function imageMediaType(path: string): string | undefined {
	const dot = path.lastIndexOf('.');
	return dot < 0 ? undefined : MEDIA_TYPES[path.slice(dot + 1).toLowerCase()];
}

export interface NativeImageNotes {
	/** The person's words, with the image notes removed. */
	text: string;
	/** Local image paths the notes named (`[Image attached at:]`), in order. */
	paths: string[];
	/** Client-sent image basenames (`[User attached image:]`), in order. */
	names: string[];
}

/**
 * A stored user prompt split into what the person typed and the images it
 * carried. A prompt with no image notes comes back unchanged, with no images.
 *
 * A `[screenshot]` at the end of a prompt with no `[Image attached at:]` beside
 * it is not claimed: it is either the person typing the word or an inline paste
 * whose bytes were never stored, and neither is ours to remove.
 */
export function splitNativeImageNotes(content: string): NativeImageNotes {
	const lines = content.split('\n');
	const paths: string[] = [];
	const names: string[] = [];

	// The block closes with its `[screenshot]` lines; the paths back it.
	let end = lines.length;
	while (end > 0 && SCREENSHOT_LINE.test(lines[end - 1].trim())) end--;
	let scan = end;
	while (scan > 0) {
		const attached = ATTACHED_AT_LINE.exec(lines[scan - 1].trim());
		if (!attached) break;
		paths.unshift(attached[1].trim());
		scan--;
	}
	if (paths.length === 0) {
		end = lines.length;
	} else {
		end = scan;
		while (end > 0 && lines[end - 1].trim() === '') end--;
	}

	// A client-sent image names itself on its own line, above the caption.
	let start = 0;
	const lead = USER_ATTACHED_LINE.exec((lines[0] ?? '').trim());
	if (lead && (paths.length > 0 || lines.length > 1)) {
		names.push(lead[1].trim());
		start = 1;
		while (start < end && lines[start].trim() === '') start++;
	}

	if (paths.length === 0 && names.length === 0) return { text: content, paths, names };
	return { text: lines.slice(start, end).join('\n').trim(), paths, names };
}

/**
 * A prompt with its image notes removed, for the places that show text only
 * (a history row's first prompt). The images themselves have nowhere to go
 * there, so only the words are wanted.
 */
export function withoutNativeImageNotes(content: string): string {
	return splitNativeImageNotes(content).text;
}
