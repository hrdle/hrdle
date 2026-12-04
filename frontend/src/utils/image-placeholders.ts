/**
 * The person's words without the `[Image #N]` placeholders Claude Code writes
 * for each image attached to the turn. Only for a turn whose images are drawn:
 * without them, the placeholder is the only sign there was one.
 */
export function withoutImagePlaceholders(content: string): string {
	return content.replace(/\[Image #\d+\][ \t]*/g, "").trim();
}
