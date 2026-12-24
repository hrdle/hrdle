import type { SessionTheme } from "../../../shared/types";
import { storageKey } from "../utils/app-storage";
import { type ColorMode, SESSION_ACCENTS, terminalSurface } from "../utils/session-colors";
import { currentTone, type TerminalTone, TONE_BASE, toneAnsi, toneHex } from "../utils/terminal-tone";

type TerminalColors = { background: string; foreground: string };

/**
 * The background a session with no color gets, and the text on it. A colored
 * session's background is this one tinted (`terminalSurface`). The light
 * background is the app's warm paper rather than Latte's blue-grey, so a light
 * terminal sits on the same ground as the chat beside it; the ANSI palette
 * below stays Latte's, which is built to be read on a light ground.
 */
const TERMINAL_BASE: Record<ColorMode, TerminalColors> = {
	dark: { background: "#1f1e1c", foreground: "#f0efea" },
	light: { background: "#faf9f5", foreground: "#4c4f69" },
};

function buildThemes(mode: ColorMode): Record<SessionTheme | "default", TerminalColors> {
	const base = TERMINAL_BASE[mode];
	const themes = { default: base } as Record<SessionTheme | "default", TerminalColors>;
	for (const theme of Object.keys(SESSION_ACCENTS) as SessionTheme[]) {
		themes[theme] = {
			background: terminalSurface(theme, base.background, mode),
			foreground: base.foreground,
		};
	}
	return themes;
}

/**
 * Mono and Phosphor: the session's tint is laid on the tone's ground and the
 * result turned into the tone. A coloured session's ground is a step brighter
 * than an uncoloured one; coloured sessions are hardly told apart from each
 * other, which is left to their names in a look that has given up hue.
 */
function buildToneThemes(tone: TerminalTone): Record<SessionTheme | "default", TerminalColors> {
	const { background, foreground } = TONE_BASE[tone];
	const themes = { default: { background, foreground } } as Record<
		SessionTheme | "default",
		TerminalColors
	>;
	for (const theme of Object.keys(SESSION_ACCENTS) as SessionTheme[]) {
		themes[theme] = {
			background: toneHex(terminalSurface(theme, background, "dark"), tone),
			foreground,
		};
	}
	return themes;
}

const TERMINAL_THEMES_DARK = buildThemes("dark");
const TERMINAL_THEMES_LIGHT = buildThemes("light");
const TERMINAL_THEMES_TONE: Record<TerminalTone, Record<SessionTheme | "default", TerminalColors>> = {
	mono: buildToneThemes("mono"),
	phosphor: buildToneThemes("phosphor"),
};
const TONE_ANSI = { mono: toneAnsi("mono"), phosphor: toneAnsi("phosphor") };

// Official Catppuccin Latte ANSI colors
export const LIGHT_ANSI_COLORS = {
	black: "#bcc0cc",
	red: "#d20f39",
	green: "#40a02b",
	yellow: "#df8e1d",
	blue: "#1e66f5",
	magenta: "#ea76cb",
	cyan: "#179299",
	white: "#5c5f77",
	brightBlack: "#acb0be",
	brightRed: "#d20f39",
	brightGreen: "#40a02b",
	brightYellow: "#df8e1d",
	brightBlue: "#1e66f5",
	brightMagenta: "#ea76cb",
	brightCyan: "#179299",
	brightWhite: "#6c6f85",
};

export function getTerminalThemes() {
	const tone = currentTone();
	if (tone) return TERMINAL_THEMES_TONE[tone];
	const isDark =
		document.documentElement.getAttribute("data-theme") !== "light";
	return isDark ? TERMINAL_THEMES_DARK : TERMINAL_THEMES_LIGHT;
}

/** A session's whole xterm theme in the current look: ground, text, cursor, selection, the 16 colours. */
export function terminalTheme(theme: string | undefined | null) {
	const colors = terminalColors(theme);
	const tone = currentTone();
	const light = isLightMode();
	return {
		background: colors.background,
		foreground: colors.foreground,
		cursor: colors.foreground,
		cursorAccent: colors.background,
		selectionBackground: tone
			? TONE_BASE[tone].selection
			: light
				? "rgba(0, 0, 0, 0.15)"
				: "rgba(255, 255, 255, 0.3)",
		...(tone ? TONE_ANSI[tone] : light ? LIGHT_ANSI_COLORS : {}),
	};
}

/**
 * The contrast every cell's text is held to: light mode, because colours
 * chosen for a dark terminal land on paper, and the toned looks, because
 * hues that differed become greys that may not.
 */
export function terminalContrast(): number {
	return isLightMode() || currentTone() ? 4.5 : 1;
}

/** How a viewport's fixed colours are turned before they are drawn. */
export function terminalRenderOptions(): { light: boolean; tone: TerminalTone | null } {
	return { light: isLightMode(), tone: currentTone() };
}

/** A session's terminal colors; a name outside the nine gets the default. */
export function terminalColors(theme: string | undefined | null): TerminalColors {
	const themes = getTerminalThemes();
	return (theme && themes[theme as SessionTheme]) || themes.default;
}

export function isLightMode() {
	return document.documentElement.getAttribute("data-theme") === "light";
}

// Font size constants and helpers
const FONT_SIZE_KEY_PREFIX = storageKey("terminal-font-size-");
export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;

/** Not under FONT_SIZE_KEY_PREFIX, so it can never be read as a session's own. */
const NEW_SESSION_FONT_SIZE_KEY = storageKey("terminal-new-session-font-size");

function readSize(key: string): number | null {
	const saved = localStorage.getItem(key);
	if (!saved) return null;
	const size = parseInt(saved, 10);
	return !Number.isNaN(size) && size >= MIN_FONT_SIZE && size <= MAX_FONT_SIZE ? size : null;
}

/** The size a session starts at until it is pinched or Ctrl+=/- changes it. Set in Settings. */
export function loadDefaultFontSize(): number {
	return readSize(NEW_SESSION_FONT_SIZE_KEY) ?? DEFAULT_FONT_SIZE;
}

/**
 * Change the size new sessions start at. A session that never had a size of
 * its own was drawn at the old default, and would jump to the new one on its
 * next load; it is given the old one first, so only sessions to come change.
 */
export function setDefaultFontSize(size: number, existingSessionIds: readonly string[]): void {
	const previous = loadDefaultFontSize();
	for (const id of existingSessionIds) {
		if (readSize(FONT_SIZE_KEY_PREFIX + id) === null) saveFontSize(id, previous);
	}
	localStorage.setItem(NEW_SESSION_FONT_SIZE_KEY, String(size));
}

export function loadFontSize(sessionId: string): number {
	return readSize(FONT_SIZE_KEY_PREFIX + sessionId) ?? loadDefaultFontSize();
}

export function saveFontSize(sessionId: string, size: number): void {
	localStorage.setItem(FONT_SIZE_KEY_PREFIX + sessionId, String(size));
}

const FONT_SIZE_EVENT = "terminal-font-size";

/**
 * Tell the session's other panes the size one of them changed to. The server
 * lays a window out on one cell grid, summed from every pane: a pane whose
 * cells grew alone was given the columns its neighbour's smaller cells fitted,
 * and drew past its edge while the neighbour was left narrow. The size is
 * stored per session, so a reload had already put every pane back in step.
 */
export function announceFontSize(sessionId: string, size: number): void {
	window.dispatchEvent(new CustomEvent(FONT_SIZE_EVENT, { detail: { sessionId, size } }));
}

export function onFontSizeAnnounced(
	sessionId: string,
	apply: (size: number) => void,
): () => void {
	const listener = (e: Event) => {
		const d = (e as CustomEvent<{ sessionId: string; size: number }>).detail;
		if (d?.sessionId === sessionId) apply(d.size);
	};
	window.addEventListener(FONT_SIZE_EVENT, listener);
	return () => window.removeEventListener(FONT_SIZE_EVENT, listener);
}
