import { memo } from "react";
import type { SelectionRange } from "../hooks/useSelectionMode";
import type { PaneTerm } from "./pane-term";
import { SelectionFeedback, SelectionHandle, SelectionPanel } from "./SelectionParts";

interface SelectionOverlayProps {
	terminalRef: React.RefObject<PaneTerm | null>;
	containerRef: React.RefObject<HTMLDivElement | null>;
	selectionRange: SelectionRange | null;
	copyFeedback: string | null;
	onHandleTouchDragStart: (e: React.TouchEvent, edge: "start" | "end") => void;
	onHandleMouseDragStart: (e: React.MouseEvent, edge: "start" | "end") => void;
	onCopy: () => void;
	onCancel: () => void;
}

export const SelectionOverlay = memo(function SelectionOverlay({
	terminalRef,
	containerRef,
	selectionRange,
	copyFeedback,
	onHandleTouchDragStart,
	onHandleMouseDragStart,
	onCopy,
	onCancel,
}: SelectionOverlayProps) {
	const term = terminalRef.current;
	// biome-ignore lint/suspicious/noExplicitAny: xterm.js exposes layout metrics via undocumented _core API
	const core = (term as any)?._core;
	const cellW = core?._renderService?.dimensions?.css?.cell?.width;
	const cellH = core?._renderService?.dimensions?.css?.cell?.height;

	// Get offset from .xterm-screen inside container
	const screenEl = containerRef.current?.querySelector(".xterm-screen");
	const containerEl = containerRef.current;
	let offsetX = 0;
	let offsetY = 0;
	if (screenEl && containerEl) {
		const sr = screenEl.getBoundingClientRect();
		const cr = containerEl.getBoundingClientRect();
		offsetX = sr.left - cr.left;
		offsetY = sr.top - cr.top;
	}

	return (
		<>
			{/* Selection highlight overlay + handles */}
			{selectionRange &&
				cellW &&
				cellH &&
				term &&
				(() => {
					const { startCol, startRow, endCol, endRow } = selectionRange;
					const rects: { x: number; y: number; w: number; h: number }[] = [];

					if (startRow === endRow) {
						rects.push({
							x: startCol * cellW,
							y: startRow * cellH,
							w: (endCol - startCol + 1) * cellW,
							h: cellH,
						});
					} else {
						rects.push({
							x: startCol * cellW,
							y: startRow * cellH,
							w: (term.cols - startCol) * cellW,
							h: cellH,
						});
						for (let r = startRow + 1; r < endRow; r++) {
							rects.push({
								x: 0,
								y: r * cellH,
								w: term.cols * cellW,
								h: cellH,
							});
						}
						rects.push({
							x: 0,
							y: endRow * cellH,
							w: (endCol + 1) * cellW,
							h: cellH,
						});
					}

					const startX = startCol * cellW + offsetX;
					const startY = startRow * cellH + offsetY;
					const endX = (endCol + 1) * cellW + offsetX;
					const endY = (endRow + 1) * cellH + offsetY;

					return (
						<>
							{rects.map((r, i) => (
								<div
									// biome-ignore lint/suspicious/noArrayIndexKey: rects regenerated each render; index is stable per-frame
									key={i}
									className="absolute pointer-events-none"
									style={{
										left: r.x + offsetX,
										top: r.y + offsetY,
										width: r.w,
										height: r.h,
										backgroundColor: "color-mix(in srgb, var(--key) 35%, transparent)",
									}}
								/>
							))}
							<SelectionHandle
								edge="start"
								x={startX}
								y={startY}
								onTouchDragStart={onHandleTouchDragStart}
								onMouseDragStart={onHandleMouseDragStart}
							/>
							<SelectionHandle
								edge="end"
								x={endX}
								y={endY}
								onTouchDragStart={onHandleTouchDragStart}
								onMouseDragStart={onHandleMouseDragStart}
							/>
						</>
					);
				})()}

			<SelectionPanel
				text={term?.getSelection() ?? ""}
				top={selectionRange ? selectionRange.startRow * (cellH || 18) + offsetY : 0}
				bottom={selectionRange ? (selectionRange.endRow + 1) * (cellH || 18) + offsetY : 0}
				height={containerEl?.clientHeight ?? 0}
				onCopy={onCopy}
				onCancel={onCancel}
			/>
			<SelectionFeedback text={copyFeedback} />
		</>
	);
});
