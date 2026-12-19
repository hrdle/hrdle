import { type CSSProperties, useMemo } from "react";
import type { SessionTheme } from "../../../shared/types";
import { chatSurface, sessionAccent } from "../utils/session-colors";
import { toneHex } from "../utils/terminal-tone";
import { useTheme } from "./useTheme";

/**
 * The chat's surfaces in the session's color, as custom properties for the
 * element the chat sits in.
 *
 * The `bg-cv-*` utilities read `--color-cv-*`, so overriding those on an
 * ancestor recolors everything under it. The bases are read from the stylesheet
 * rather than repeated here; `--color-conv-*` is where they are defined.
 *
 * In Mono and Phosphor the tinted surface is turned into the tone, as the
 * terminal's is: a coloured session's chat is a step brighter, with no hue.
 */
export function useChatTint(theme: SessionTheme | undefined): CSSProperties | undefined {
	const { theme: look, scheme } = useTheme();
	return useMemo(() => {
		if (!sessionAccent(theme)) return undefined;
		const root = getComputedStyle(document.documentElement);
		const read = (name: string) => root.getPropertyValue(name).trim();
		const bg = read("--color-conv-bg");
		const bubble = read("--color-conv-bubble");
		if (!/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(bubble)) return undefined;
		const toned = look === "mono" || look === "phosphor" ? look : null;
		const surface = (base: string) => {
			const tinted = chatSurface(theme, base, scheme);
			return toned ? toneHex(tinted, toned) : tinted;
		};
		return {
			"--color-cv-bg": surface(bg),
			"--color-cv-bubble": surface(bubble),
		} as CSSProperties;
	}, [theme, look, scheme]);
}
