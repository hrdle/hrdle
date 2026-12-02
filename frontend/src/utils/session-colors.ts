import type { SessionTheme } from "../../../shared/types";

/**
 * A session's color, and everything drawn in it.
 *
 * A session stores one color name. The list's stripe, the picker's swatch, the
 * terminal's background and the chat's background are all that color mixed
 * into the surface behind it, at a strength per mode, so a color reads as the
 * same session wherever it appears and a new surface needs no table of its own.
 */
export const SESSION_ACCENTS: Record<SessionTheme, string> = {
	red: "#ef4444",
	orange: "#f97316",
	amber: "#f59e0b",
	green: "#22c55e",
	teal: "#14b8a6",
	blue: "#3b82f6",
	indigo: "#6366f1",
	purple: "#a855f7",
	pink: "#ec4899",
};

/**
 * The accent for a stored color name, or nothing. The name comes from the
 * server, which also relays peers and data written by older versions, so a
 * name outside the nine (`default`, `ocean`) is no color rather than a crash.
 */
export function sessionAccent(theme: string | undefined | null): string | undefined {
	return theme && Object.hasOwn(SESSION_ACCENTS, theme)
		? SESSION_ACCENTS[theme as SessionTheme]
		: undefined;
}

/**
 * How much of the color a surface takes. A dark surface needs more of it to
 * show at all; on a light one the same share turns the page pastel.
 */
const TINT_SHARE = { dark: 0.16, light: 0.09 } as const;

/**
 * The chat takes half of the terminal's share: it is where long text and code
 * are read, so it says which session this is without coloring the reading.
 */
const CHAT_SHARE = 0.5;

function parseHex(hex: string): [number, number, number] {
	const h = hex.replace("#", "");
	return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [
		number,
		number,
		number,
	];
}

/** `share` of `color` over `base`, in sRGB. Both are `#rrggbb`. */
export function mixHex(color: string, base: string, share: number): string {
	const c = parseHex(color);
	const b = parseHex(base);
	return `#${c
		.map((v, i) =>
			Math.round(b[i] + (v - b[i]) * share)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

export type ColorMode = "light" | "dark";

/** A terminal background: the base itself when the session has no color. */
export function terminalSurface(
	theme: string | undefined | null,
	base: string,
	mode: ColorMode,
): string {
	const accent = sessionAccent(theme);
	return accent ? mixHex(accent, base, TINT_SHARE[mode]) : base;
}

/** The same for the chat, at the chat's lighter share. */
export function chatSurface(
	theme: string | undefined | null,
	base: string,
	mode: ColorMode,
): string {
	const accent = sessionAccent(theme);
	return accent ? mixHex(accent, base, TINT_SHARE[mode] * CHAT_SHARE) : base;
}
