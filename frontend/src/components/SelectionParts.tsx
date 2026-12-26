import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/Button";

/** What selecting by a held finger looks like, in the terminal and in the chat. */

const HANDLE_PX = 32;

/** A round handle at one end of what is selected; `x` and `y` are that end's outer corner. */
export function SelectionHandle({
	edge,
	x,
	y,
	onTouchDragStart,
	onMouseDragStart,
}: {
	edge: "start" | "end";
	x: number;
	y: number;
	onTouchDragStart: (e: React.TouchEvent, edge: "start" | "end") => void;
	onMouseDragStart?: (e: React.MouseEvent, edge: "start" | "end") => void;
}) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dragged, which has no role
		<div
			data-selection-control
			className="absolute z-50 touch-none flex items-center justify-center select-none"
			style={{
				left: x - HANDLE_PX / 2,
				top: edge === "start" ? y - HANDLE_PX : y + 4,
				width: HANDLE_PX,
				height: HANDLE_PX,
				borderRadius: "50%",
				backgroundColor: "var(--key)",
				border: "2px solid white",
				boxShadow: "0 2px 8px rgba(0,0,0,0.5)",
				WebkitTouchCallout: "none",
				WebkitUserSelect: "none",
			}}
			onTouchStart={(e) => {
				e.stopPropagation();
				// No preventDefault: React registers `touchstart` passively,
				// so it is ignored. `touch-none` above is what stops the drag
				// from scrolling the page.
				onTouchDragStart(e, edge);
			}}
			onMouseDown={(e) => {
				e.stopPropagation();
				onMouseDragStart?.(e, edge);
			}}
			onContextMenu={(e) => e.preventDefault()}
		>
			<span className="text-key-text text-xs font-bold">{edge === "start" ? "S" : "E"}</span>
		</div>
	);
}

/** Where the panel stands at the top, under the words that say what this is. */
const PANEL_TOP_PX = 36;
/** How far it keeps from what is selected, for the handle there. */
const CLEAR_PX = HANDLE_PX + 8;

/** What is selected and what to do with it: at the top, or under a selection it would cover there, if there is room. */
export function SelectionPanel({
	text,
	top,
	bottom,
	height,
	onCopy,
	onCancel,
}: {
	text: string;
	/** Where the selection starts and ends, from the top of the box this is in. */
	top: number;
	bottom: number;
	height: number;
	onCopy: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslation();
	const panel = useRef<HTMLDivElement>(null);
	const [tall, setTall] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes its height
	useLayoutEffect(() => setTall(panel.current?.offsetHeight ?? 0), [text]);
	const under = top - CLEAR_PX < PANEL_TOP_PX + tall && bottom + CLEAR_PX + PANEL_TOP_PX + tall < height;
	const panelTop = under ? bottom + CLEAR_PX + PANEL_TOP_PX : PANEL_TOP_PX;
	const button = (act: () => void) => ({
		"data-selection-control": true,
		onTouchEnd: (e: React.TouchEvent) => {
			e.preventDefault();
			e.stopPropagation();
			act();
		},
		onClick: act,
	});
	return (
		<>
			<div
				className="absolute left-2 z-40 rounded-chip border border-th-border bg-th-surface/90 px-2 py-1 text-caption font-medium text-th-text pointer-events-none shadow-float"
				style={{ top: under ? panelTop - 28 : 8 }}
			>
				{t("textSelection.mode")}
			</div>
			{text && (
				// biome-ignore lint/a11y/noStaticElementInteractions: keeps presses from the text behind it
				<div
					ref={panel}
					data-selection-control
					className="absolute left-2 right-2 z-40 bg-th-bg/90 border border-th-border rounded-card px-3 py-2 shadow-sheet max-h-[40vh] overflow-auto select-none"
					style={{ top: panelTop, WebkitTouchCallout: "none" }}
					onMouseDown={(e) => e.stopPropagation()}
					onContextMenu={(e) => e.preventDefault()}
				>
					<pre className="text-th-text-soft font-mono text-caption whitespace-pre-wrap break-all mb-2">{text}</pre>
					<div className="flex gap-2">
						<Button variant="primary" {...button(onCopy)}>
							{t("url.copy")}
						</Button>
						<Button variant="secondary" {...button(onCancel)}>
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			)}
		</>
	);
}

/** Says for a moment how the copy went. */
export function SelectionFeedback({ text }: { text: string | null }) {
	if (!text) return null;
	return (
		<div className="absolute top-12 left-1/2 -translate-x-1/2 z-50 rounded-control border border-th-border bg-th-surface-active px-3 py-2 text-body font-medium text-th-text shadow-float pointer-events-none">
			{text}
		</div>
	);
}
