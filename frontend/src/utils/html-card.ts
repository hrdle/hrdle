/**
 * A card the agent draws in the chat: an HTML fragment written in a fenced
 * block whose language is `card`, drawn in a sandboxed frame. The frame has
 * an opaque origin, so the card's scripts run without reaching the app's
 * storage or token.
 */
export const CARD_LANGUAGE = "card";

export const CARD_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

export const CARD_HEIGHT_MESSAGE = "card-height";

export const CARD_MAX_HEIGHT = 1200;

export interface CardPalette {
	scheme: "light" | "dark";
	text: string;
	muted: string;
	surface: string;
	border: string;
	accent: string;
}

/**
 * The card's whole document. The palette arrives as CSS variables the agent
 * is told to use, so a card reads as part of the conversation in either
 * theme. The frame cannot measure itself from outside, so the document
 * reports its own height whenever it changes.
 */
export function cardDocument(html: string, palette: CardPalette): string {
	const vars = `--text:${palette.text};--muted:${palette.muted};--surface:${palette.surface};--border:${palette.border};--accent:${palette.accent}`;
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>:root{color-scheme:${palette.scheme};${vars}}html,body{margin:0;background:transparent}body{color:var(--text);font:14px/1.6 system-ui,-apple-system,"Noto Sans JP",sans-serif;overflow:hidden}a{color:var(--accent)}</style></head><body>${html}<script>(function(){var last=0;function send(){var h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h!==last){last=h;parent.postMessage({type:${JSON.stringify(CARD_HEIGHT_MESSAGE)},height:h},"*")}}new ResizeObserver(send).observe(document.documentElement);addEventListener("load",send);send()})()</script></body></html>`;
}
