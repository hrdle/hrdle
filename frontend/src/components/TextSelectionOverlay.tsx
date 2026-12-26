import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { useTextSelection } from "../hooks/useTextSelection";
import { SelectionFeedback, SelectionHandle, SelectionPanel } from "./SelectionParts";

interface Place {
	start: { x: number; y: number; shown: boolean };
	end: { x: number; y: number; shown: boolean };
}

/** The handles and the panel for text selected in a list that scrolls, drawn over that list's box. */
export function TextSelectionOverlay({ listRef, of }: { listRef: RefObject<HTMLElement | null>; of: ReturnType<typeof useTextSelection> }) {
	const { selection, feedback, boxes, dragging, dragHandle, copy, cancel } = of;
	const layer = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<Place | null>(null);
	const on = !!selection;
	// Every frame: the text moves as the list scrolls and as what is above it grows.
	useLayoutEffect(() => {
		if (!on) return setPlace(null);
		let frame = 0;
		const put = () => {
			frame = requestAnimationFrame(put);
			const list = listRef.current?.getBoundingClientRect();
			const at = boxes();
			if (!list || !at || !layer.current) return;
			const { left, top } = layer.current.getBoundingClientRect();
			// Not in the way of finding the text under a finger.
			layer.current.style.pointerEvents = dragging() ? "none" : "";
			const shown = (y: number) => y > list.top && y < list.bottom;
			const next: Place = {
				start: { x: at.start.left - left, y: at.start.top - top, shown: shown(at.start.bottom) },
				end: { x: at.end.right - left, y: at.end.bottom - top, shown: shown(at.end.top) },
			};
			setPlace((p) => (JSON.stringify(p) === JSON.stringify(next) ? p : next));
		};
		put();
		return () => cancelAnimationFrame(frame);
	}, [on, listRef, boxes, dragging]);

	return (
		// No height of its own, so what is behind it is still the list's to scroll.
		<div ref={layer} className="absolute inset-x-0 top-0 z-40 h-0">
			{selection && place && (
				<>
					{place.start.shown && <SelectionHandle edge="start" x={place.start.x} y={place.start.y} onTouchDragStart={dragHandle} />}
					{place.end.shown && <SelectionHandle edge="end" x={place.end.x} y={place.end.y} onTouchDragStart={dragHandle} />}
					<SelectionPanel text={selection.text} top={place.start.y} bottom={place.end.y} height={listRef.current?.clientHeight ?? 0} onCopy={copy} onCancel={cancel} />
				</>
			)}
			<SelectionFeedback text={feedback} />
		</div>
	);
}
