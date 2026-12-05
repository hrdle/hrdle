import { EVEN_AI_MARKER } from "../../../shared/types";

/** The words of a turn the main received through Even AI, or null when it did not. */
export function evenAiUtterance(content: string | undefined): string | null {
	if (!content?.startsWith(EVEN_AI_MARKER)) return null;
	return content.slice(EVEN_AI_MARKER.length).trim();
}
