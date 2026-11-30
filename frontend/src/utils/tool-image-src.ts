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
