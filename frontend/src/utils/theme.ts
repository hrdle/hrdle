import { storageKey } from "./app-storage";

/**
 * The four looks of the app. Each is one lighting of the same lamps: the tokens
 * in `index.css` are what differs, keyed by `data-palette` on `<html>`.
 *
 * `data-theme` stays the light/dark scheme alone, because forty call sites
 * (the `light:` variant, the terminal palettes, the charts, the frames given
 * to spaces) only ever ask whether the ground is pale.
 */
export const THEMES = ["night", "day", "mono", "phosphor"] as const;
export type Theme = (typeof THEMES)[number];

/** How Mono and Phosphor roughen the screen. Night and Day take none. */
export const NOISES = ["film", "interference"] as const;
export type Noise = (typeof NOISES)[number];

export type Scheme = "dark" | "light";

interface ThemeInfo {
	scheme: Scheme;
	/** The browser chrome's colour, the theme's ground. */
	chrome: string;
	/** The noise this theme takes when nobody has chosen one; null for none. */
	noise: Noise | null;
}

/** `chrome` repeats each theme's `--color-bg`; index.html repeats this table. */
export const THEME_INFO: Record<Theme, ThemeInfo> = {
	night: { scheme: "dark", chrome: "#1c1b19", noise: null },
	day: { scheme: "light", chrome: "#faf9f5", noise: null },
	mono: { scheme: "dark", chrome: "#050505", noise: "film" },
	phosphor: { scheme: "dark", chrome: "#04140a", noise: "interference" },
};

export const THEME_STORAGE_KEY = storageKey("theme");
export const NOISE_STORAGE_KEY = storageKey("noise");

export function parseTheme(value: string | null): Theme {
	if ((THEMES as readonly string[]).includes(value ?? "")) return value as Theme;
	// Migration: the two-way switch stored "light" / "dark". Delete after 2026-12-26.
	if (value === "light") return "day";
	return "night";
}

export function parseNoise(value: string | null): Noise | null {
	return (NOISES as readonly string[]).includes(value ?? "") ? (value as Noise) : null;
}

/** The noise drawn for a theme: the chosen one where the theme takes any. */
export function effectiveNoise(theme: Theme, chosen: Noise | null): Noise | null {
	const fallback = THEME_INFO[theme].noise;
	return fallback ? (chosen ?? fallback) : null;
}

export function applyTheme(root: HTMLElement, theme: Theme, noise: Noise | null): void {
	const info = THEME_INFO[theme];
	root.setAttribute("data-theme", info.scheme);
	root.setAttribute("data-palette", theme);
	const drawn = effectiveNoise(theme, noise);
	if (drawn) root.setAttribute("data-noise", drawn);
	else root.removeAttribute("data-noise");
	root.ownerDocument
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", info.chrome);
}
