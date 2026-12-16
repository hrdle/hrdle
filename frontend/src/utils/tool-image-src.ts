import { LOCAL_PEER_ID, type ToolResultImage } from "../../../shared/types";

/**
 * Where a tool image is read from. One named by `filename` is a file on the
 * server the conversation is on; a peer's is fetched through this server's
 * relay, like the rest of its chat. One still carrying its bytes is inlined.
 */
export function toolImageSrc(
	image: ToolResultImage,
	peerId: string | undefined,
	apiBase = "",
): string | null {
	if (image.filename) {
		const name = encodeURIComponent(image.filename);
		return peerId && peerId !== LOCAL_PEER_ID
			? `${apiBase}/api/images/peer/${encodeURIComponent(peerId)}/${name}`
			: `${apiBase}/api/images/${name}`;
	}
	return image.data ? `data:${image.mediaType};base64,${image.data}` : null;
}

/**
 * Tools whose image result is the file the call named, by name: Claude Code's
 * `Read`, pi's `read`, Codex's `view_image`, Sakana Code's `read_image` and
 * Antigravity CLI's `read_file`. Such a card shows the picture
 * even while folded, since the file it read is what the card is about. Any other tool's images
 * stay in its result, where they are one part of an output.
 */
const FILE_READ_TOOLS = new Set(["Read", "read", "view_image", "read_image", "read_file"]);

export function readImagePreview(
	toolName: string | undefined,
	images: ToolResultImage[] | undefined,
): ToolResultImage[] | null {
	if (!toolName || !FILE_READ_TOOLS.has(toolName)) return null;
	return images && images.length > 0 ? images : null;
}
