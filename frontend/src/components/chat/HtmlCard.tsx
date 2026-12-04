import { useEffect, useMemo, useRef, useState } from "react";
import {
	CARD_HEIGHT_MESSAGE,
	CARD_MAX_HEIGHT,
	CARD_SANDBOX,
	type CardPalette,
	cardDocument,
} from "../../utils/html-card";

function readPalette(el: Element | null): CardPalette {
	const style = getComputedStyle(el ?? document.documentElement);
	const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
	return {
		scheme: document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark",
		text: v("--color-conv-text", "#f0efea"),
		muted: v("--color-conv-text-muted", "#8b8981"),
		surface: v("--color-conv-surface", "#2f2f2c"),
		border: v("--color-conv-border", "#3d3d39"),
		accent: v("--color-conv-accent", "#d97757"),
	};
}

/** An HTML card from the conversation, drawn at the height its content asks for. */
export function HtmlCard({ html }: { html: string }) {
	const wrapRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(48);
	const [palette, setPalette] = useState<CardPalette | null>(null);

	useEffect(() => {
		setPalette(readPalette(wrapRef.current));
	}, []);

	useEffect(() => {
		const onMessage = (e: MessageEvent) => {
			if (e.source !== frameRef.current?.contentWindow) return;
			const data = e.data as { type?: string; height?: unknown };
			if (data?.type !== CARD_HEIGHT_MESSAGE || typeof data.height !== "number") return;
			setHeight(Math.max(16, Math.min(CARD_MAX_HEIGHT, data.height)));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	const doc = useMemo(() => (palette ? cardDocument(html, palette) : null), [html, palette]);

	return (
		<div ref={wrapRef} className="my-3" data-testid="chat-html-card">
			{doc && (
				<iframe
					ref={frameRef}
					srcDoc={doc}
					sandbox={CARD_SANDBOX}
					title="card"
					style={{ height, colorScheme: palette?.scheme }}
					className="block w-full border-0 bg-transparent"
				/>
			)}
		</div>
	);
}
