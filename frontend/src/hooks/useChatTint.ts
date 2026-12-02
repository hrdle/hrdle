import { type CSSProperties, useMemo } from "react";
import type { SessionTheme } from "../../../shared/types";
import { chatSurface, sessionAccent } from "../utils/session-colors";
import { useIsLightMode } from "./useIsLightMode";

/**
 * The chat's surfaces in the session's color, as custom properties for the
 * element the chat sits in.
 *
 * The `bg-cv-*` utilities read `--color-cv-*`, so overriding those on an
 * ancestor recolors everything under it. The bases are read from the stylesheet
 * rather than repeated here; `--color-conv-*` is where they are defined.
 */
export function useChatTint(theme: SessionTheme | undefined): CSSProperties | undefined {
	const light = useIsLightMode();
	return useMemo(() => {
		if (!sessionAccent(theme)) return undefined;
		const root = getComputedStyle(document.documentElement);
		const read = (name: string) => root.getPropertyValue(name).trim();
		const bg = read("--color-conv-bg");
		const bubble = read("--color-conv-bubble");
		if (!/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(bubble)) return undefined;
		const mode = light ? "light" : "dark";
		return {
			"--color-cv-bg": chatSurface(theme, bg, mode),
			"--color-cv-bubble": chatSurface(theme, bubble, mode),
		} as CSSProperties;
	}, [theme, light]);
}
