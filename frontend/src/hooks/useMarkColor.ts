import { useCallback } from "react";
import { toneMarkHex } from "../utils/terminal-tone";
import { useTheme } from "./useTheme";

/**
 * How a session's or a server's own color is drawn as a line, a dot or a name:
 * itself in Night and Day, the look's own hue in Mono and Phosphor. A swatch
 * the color is chosen from does not go through this, or there would be nothing
 * to choose between.
 */
export function useMarkColor(): (color: string | undefined) => string | undefined {
	const { theme } = useTheme();
	return useCallback(
		(color) => (color && (theme === "mono" || theme === "phosphor") ? toneMarkHex(color, theme) : color),
		[theme],
	);
}
