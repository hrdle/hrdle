import { type CSSProperties, useMemo } from "react";
import type { SessionTheme } from "../../../shared/types";
import { chatSurface, sessionAccent } from "../utils/session-colors";
import { useTheme } from "./useTheme";

/**
 * The chat's surfaces in the session's color, as custom properties for the
 * element the chat sits in.
 *
 * The `bg-cv-*` utilities read `--color-cv-*`, so overriding those on an
 * ancestor recolors everything under it. The bases are read from the stylesheet
 * rather than repeated here; `--color-conv-*` is where they are defined.
 *
 * Mono and Phosphor take no tint: a session's hue on them would be the one
 * colour on a screen that has none.
 */
export function useChatTint(theme: SessionTheme | undefined): CSSProperties | undefined {
	const { theme: look, scheme } = useTheme();
	return useMemo(() => {
		if (look === "mono" || look === "phosphor") return undefined;
		if (!sessionAccent(theme)) return undefined;
		const root = getComputedStyle(document.documentElement);
		const read = (name: string) => root.getPropertyValue(name).trim();
		const bg = read("--color-conv-bg");
		const bubble = read("--color-conv-bubble");
		if (!/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(bubble)) return undefined;
		return {
			"--color-cv-bg": chatSurface(theme, bg, scheme),
			"--color-cv-bubble": chatSurface(theme, bubble, scheme),
		} as CSSProperties;
	}, [theme, look, scheme]);
}
