import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { GrabBar } from "../components/ui/GrabBar";
import { type KeyboardSpot, arrowSpot, nextSpot, snapSpot, spotLeft, spotName } from "../utils/keyboard-cover";
import { useKeyboardOnScreen } from "./on-screen";
import { KEYBOARD_BASE_WIDTH, KEYBOARD_SIZES } from "./placement";

interface DockedSlotProps {
	spot: KeyboardSpot;
	/** The chosen size, as a share of the keyboard's own width. */
	scale: number;
	/**
	 * The room it may sit in, from the left of the pane column: the column, and
	 * the dashboard beside it when that is open. `offset` is where it starts from
	 * the column's left edge: negative with the dashboard on the left.
	 */
	region: { width: number; height: number; offset?: number } | null;
	/**
	 * In the column's flow, above or below the panes, which then shrink whole.
	 * For a server that cannot leave a pane the part of it beside the keyboard.
	 */
	inFlow?: boolean;
	/** Above the walkthrough's overlay, while it is showing the keyboard. */
	raised?: boolean;
	/** The element the layout measures the panes' cover by. */
	containerRef?: (el: HTMLDivElement | null) => void;
	/** Only its edge is chosen here: its place across, which the panes' keyboard shares, is kept. */
	edgeOnly?: boolean;
	onSpot: (spot: KeyboardSpot) => void;
	children: ReactNode;
}

const HANDLE_HEIGHT = 24;
const TOUCH_TARGET_PX = 44;

/**
 * Where the tablet's keyboard sits, whichever keyboard is in it: at the top or
 * bottom edge, at the left, centre or right, moved by the handle on top and
 * settling at the nearest of those when let go. The keyboard inside is laid
 * out at its own width and scaled whole, so its rows look the same wherever
 * it sits and at whatever size.
 */
export function DockedSlot({ spot, scale, region, inFlow, raised, containerRef, edgeOnly, onSpot, children }: DockedSlotProps) {
	const { t } = useTranslation();
	const el = useRef<HTMLDivElement | null>(null);
	useKeyboardOnScreen(el);
	const start = useRef<{ x: number; y: number; id: number } | null>(null);
	const [drag, setDrag] = useState<{ dx: number; dy: number } | null>(null);

	const zoom = region ? Math.min(scale, region.width / KEYBOARD_BASE_WIDTH) : scale;
	const width = Math.round(KEYBOARD_BASE_WIDTH * zoom);

	const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (start.current) return;
		// Moving it leaves the field it types into with the focus.
		e.preventDefault();
		start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
		e.currentTarget.setPointerCapture(e.pointerId);
		setDrag({ dx: 0, dy: 0 });
	};
	const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		setDrag({ dx: e.clientX - s.x, dy: e.clientY - s.y });
	};
	const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		start.current = null;
		const box = el.current?.getBoundingClientRect();
		const column = el.current?.offsetParent?.getBoundingClientRect();
		setDrag(null);
		if (!box || !column || e.type === "pointercancel") return;
		const left = column.left + (region?.offset ?? 0);
		const next = snapSpot(box.left + box.width / 2, box.top + box.height / 2, {
			left,
			top: column.top,
			right: left + (region?.width ?? column.width),
			bottom: column.top + (region?.height ?? column.height),
		});
		onSpot(edgeOnly ? { ...next, align: spot.align } : next);
	};
	const onHandleKey = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
		const next = arrowSpot(spot, e.key, edgeOnly);
		if (!next) return;
		e.preventDefault();
		onSpot(next);
	};
	// Taken off the page with the focus in it, it would leave no blur behind,
	// and the field it stood in for would go on being taken as focused.
	const handle = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		const button = handle.current;
		return () => button?.blur();
	}, []);
	const pressed = nextSpot(spot, edgeOnly);

	const placed = inFlow
		? {
				order: spot.edge === "top" ? -1 : undefined,
				alignSelf: spot.align === "left" ? "flex-start" : spot.align === "right" ? "flex-end" : "center",
			}
		: {
				position: "absolute" as const,
				left: region ? (region.offset ?? 0) + spotLeft(spot, region.width, width) : undefined,
				right: region ? undefined : 0,
				...(spot.edge === "top" ? { top: 0 } : { bottom: 0 }),
			};

	return (
		<div
			ref={(node) => {
				el.current = node;
				containerRef?.(node);
			}}
			data-docked-keyboard={`${spot.edge}-${spot.align}`}
			// A tap on the slot around the keyboard does not take the focus from the field it types into.
			onMouseDown={(e) => e.preventDefault()}
			className={`shrink-0 has-data-aside:hidden ${raised ? "z-[10002]" : "z-20"} ${inFlow ? "relative" : ""}`}
			style={{
				...placed,
				width,
				// Not the column's width: the region reaches past it, and a slot cut
				// short of the keyboard in it would have the panes' cover cut too.
				maxWidth: region ? undefined : "100%",
				transform: drag ? `translate(${drag.dx}px, ${drag.dy}px)` : undefined,
			}}
		>
			<div
				data-keyboard-slides
				className={`border border-th-border bg-th-bg rounded-lg px-2.5 pb-2.5 ${drag ? "shadow-2xl" : "shadow-lg"}`}
				style={{ width: KEYBOARD_BASE_WIDTH, zoom }}
				// Smaller than the medium size its smallest text cannot be read.
				data-tiny-keyboard={zoom < KEYBOARD_SIZES.medium || undefined}
			>
				<div
					data-keyboard-handle
					className={`relative flex items-center justify-center ${drag ? "cursor-grabbing" : "cursor-grab"}`}
					style={{ touchAction: "none", height: HANDLE_HEIGHT }}
					onPointerDown={onDown}
					onPointerMove={onMove}
					onPointerUp={onUp}
					onPointerCancel={onUp}
				>
					{/* The handle is the only way to move it by finger, and drawn smaller than a
					    finger at the smaller sizes: what it answers to reaches up to a
					    finger's height, above the keyboard rather than over the keys.
					    At the top edge, above it is the header, whose buttons keep
					    their taps. */}
					{spot.edge === "bottom" && (
						<span
							aria-hidden
							className="absolute inset-x-0 bottom-0"
							style={{ height: Math.max(HANDLE_HEIGHT, TOUCH_TARGET_PX / zoom) }}
						/>
					)}
					<button
						ref={handle}
						type="button"
						data-keyboard-move
						aria-label={t("softKeyboard.moveTo", {
							to: t(`softKeyboard.spots.${spotName(pressed)}`),
							from: t(`softKeyboard.spots.${spotName(spot)}`),
						})}
						className="absolute inset-y-0 left-1/2 flex w-16 -translate-x-1/2 cursor-[inherit] items-center justify-center rounded-lg"
						// A key or a screen reader's activation; a finger's tap (which has a
						// count) is a drag that went nowhere.
						onClick={(e) => {
							if (e.detail === 0) onSpot(pressed);
						}}
						onKeyDown={onHandleKey}
					>
						<GrabBar />
					</button>
				</div>
				{children}
			</div>
		</div>
	);
}
