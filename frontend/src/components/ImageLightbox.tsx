import { Expand, Shrink, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
	clampOffset,
	fillFromStart,
	fillScale,
	IDENTITY_ZOOM,
	isZoomed,
	type PinchStart,
	type Point,
	panBy,
	pinchTo,
	type Size,
	toggleZoomAt,
	wheelFactor,
	type ZoomState,
	zoomAt,
} from "../utils/image-zoom";

const TAP_SLOP = 10;
const TAP_MAX_MS = 350;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 40;

interface Gesture {
	start: Point;
	startTime: number;
	last: Point;
	moved: boolean;
	/** A second finger landed at some point: the gesture can no longer be a tap. */
	multi: boolean;
	pinch: PinchStart | null;
}

/**
 * The chat's full-screen image view: pinch or wheel to zoom, drag to pan,
 * double tap to zoom in on a spot and back out.
 *
 * Unzoomed, a tap closes it as it always did. The close waits out the
 * double-tap window, except for a tap on the backdrop, which cannot be the
 * first half of zooming into the image. Zoomed, a tap does nothing, so
 * letting go of a pan never closes it.
 *
 * Portalled to `#root`, which is the box every full-screen overlay is fixed
 * against (it already keeps clear of the status bar and the soft keyboard).
 * Rendered in place, inside the chat, it was held under the chat's own
 * stacking context and the bottom bar stayed drawn over it.
 */
export function ImageLightbox({
	src,
	onClose,
}: {
	src: string;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const viewRef = useRef<HTMLDivElement>(null);
	const imgRef = useRef<HTMLImageElement>(null);
	const [zoom, setZoomState] = useState<ZoomState>(IDENTITY_ZOOM);
	const zoomRef = useRef(zoom);
	const [animate, setAnimate] = useState(false);
	const [canFill, setCanFill] = useState(false);
	const pointers = useRef(new Map<number, Point>());
	const gesture = useRef<Gesture | null>(null);
	const lastTap = useRef<{ at: Point; time: number } | null>(null);
	const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const setZoom = useCallback((next: ZoomState, animated: boolean) => {
		zoomRef.current = next;
		setAnimate(animated);
		setZoomState(next);
	}, []);

	/** The view, and the image at its fitted size (its layout box ignores the transform). */
	const sizes = useCallback((): { fit: Size; view: Size } | null => {
		const view = viewRef.current;
		const img = imgRef.current;
		if (!view || !img) return null;
		return {
			fit: { w: img.offsetWidth, h: img.offsetHeight },
			view: { w: view.clientWidth, h: view.clientHeight },
		};
	}, []);

	const toLocal = useCallback((clientX: number, clientY: number): Point => {
		const rect = viewRef.current?.getBoundingClientRect();
		if (!rect) return { x: 0, y: 0 };
		return {
			x: clientX - rect.left - rect.width / 2,
			y: clientY - rect.top - rect.height / 2,
		};
	}, []);

	const measureFill = useCallback(() => {
		const s = sizes();
		setCanFill(s ? fillScale(s.fit, s.view) !== null : false);
	}, [sizes]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	useEffect(
		() => () => {
			if (closeTimer.current) clearTimeout(closeTimer.current);
		},
		[],
	);

	// A rotation changes both the fitted size and the view; keep the pan in bounds.
	useEffect(() => {
		const onResize = () => {
			const s = sizes();
			if (!s) return;
			setZoom(clampOffset(zoomRef.current, s.fit, s.view), false);
			measureFill();
		};
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [sizes, setZoom, measureFill]);

	// React's onWheel is passive, and the page would scroll or zoom underneath.
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const s = sizes();
			if (!s) return;
			const z = zoomRef.current;
			const factor = wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey);
			setZoom(
				zoomAt(z, toLocal(e.clientX, e.clientY), z.scale * factor, s.fit, s.view),
				false,
			);
		};
		view.addEventListener("wheel", onWheel, { passive: false });
		return () => view.removeEventListener("wheel", onWheel);
	}, [sizes, toLocal, setZoom]);

	const pinchStartFrom = (): PinchStart | null => {
		const [a, b] = [...pointers.current.values()];
		if (!a || !b) return null;
		return {
			state: zoomRef.current,
			mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
			distance: Math.hypot(a.x - b.x, a.y - b.y),
		};
	};

	const onImage = (p: Point): boolean => {
		const s = sizes();
		if (!s) return false;
		const z = zoomRef.current;
		return (
			Math.abs(p.x - z.x) <= (s.fit.w * z.scale) / 2 &&
			Math.abs(p.y - z.y) <= (s.fit.h * z.scale) / 2
		);
	};

	const handleTap = (p: Point) => {
		const now = Date.now();
		const prev = lastTap.current;
		if (
			prev &&
			now - prev.time < DOUBLE_TAP_MS &&
			Math.hypot(p.x - prev.at.x, p.y - prev.at.y) < DOUBLE_TAP_SLOP
		) {
			lastTap.current = null;
			if (closeTimer.current) clearTimeout(closeTimer.current);
			closeTimer.current = null;
			const s = sizes();
			if (s) setZoom(toggleZoomAt(zoomRef.current, p, s.fit, s.view), true);
			return;
		}
		lastTap.current = { at: p, time: now };
		if (isZoomed(zoomRef.current)) return;
		if (!onImage(p)) {
			onClose();
			return;
		}
		closeTimer.current = setTimeout(onClose, DOUBLE_TAP_MS);
	};

	const onPointerDown = (e: React.PointerEvent) => {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		const p = toLocal(e.clientX, e.clientY);
		pointers.current.set(e.pointerId, p);
		setAnimate(false);
		if (pointers.current.size === 1) {
			gesture.current = {
				start: p,
				startTime: Date.now(),
				last: p,
				moved: false,
				multi: false,
				pinch: null,
			};
		} else if (gesture.current) {
			gesture.current.multi = true;
			gesture.current.pinch = pinchStartFrom();
		}
	};

	const onPointerMove = (e: React.PointerEvent) => {
		if (!pointers.current.has(e.pointerId)) return;
		const g = gesture.current;
		const s = sizes();
		if (!g || !s) return;
		const p = toLocal(e.clientX, e.clientY);
		pointers.current.set(e.pointerId, p);

		if (pointers.current.size >= 2 && g.pinch) {
			const [a, b] = [...pointers.current.values()];
			setZoom(
				pinchTo(
					g.pinch,
					{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
					Math.hypot(a.x - b.x, a.y - b.y),
					s.fit,
					s.view,
				),
				false,
			);
			return;
		}

		if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > TAP_SLOP) g.moved = true;
		if (isZoomed(zoomRef.current)) {
			setZoom(panBy(zoomRef.current, p.x - g.last.x, p.y - g.last.y, s.fit, s.view), false);
		}
		g.last = p;
	};

	const onPointerEnd = (e: React.PointerEvent) => {
		if (!pointers.current.delete(e.pointerId)) return;
		const g = gesture.current;
		if (!g) return;
		const remaining = [...pointers.current.values()];
		if (remaining.length === 1) {
			// One finger left after a pinch: carry on as a pan from where it is,
			// rather than jumping by the distance it moved during the pinch.
			g.pinch = null;
			g.last = remaining[0];
			return;
		}
		if (remaining.length >= 2) {
			g.pinch = pinchStartFrom();
			return;
		}
		gesture.current = null;
		if (e.type === "pointercancel") return;
		if (!g.multi && !g.moved && Date.now() - g.startTime < TAP_MAX_MS) {
			handleTap(toLocal(e.clientX, e.clientY));
		} else if (!isZoomed(zoomRef.current) && zoomRef.current !== IDENTITY_ZOOM) {
			setZoom(IDENTITY_ZOOM, true);
		}
	};

	const toggleFill = () => {
		const s = sizes();
		if (!s) return;
		setZoom(
			isZoomed(zoomRef.current) ? IDENTITY_ZOOM : fillFromStart(s.fit, s.view),
			true,
		);
	};

	const zoomed = isZoomed(zoom);
	const stop = (e: React.SyntheticEvent) => e.stopPropagation();
	const buttonClass =
		"flex h-tap w-tap items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70";

	return createPortal(
		// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a gesture surface; the keyboard has Escape and the buttons
		<div
			ref={viewRef}
			data-testid="image-lightbox"
			className="fixed inset-0 z-[10000] touch-none select-none overflow-hidden overscroll-none bg-black/90"
			onPointerDown={(e) => {
				e.stopPropagation();
				onPointerDown(e);
			}}
			onPointerMove={(e) => {
				e.stopPropagation();
				onPointerMove(e);
			}}
			onPointerUp={(e) => {
				e.stopPropagation();
				onPointerEnd(e);
			}}
			onPointerCancel={(e) => {
				e.stopPropagation();
				onPointerEnd(e);
			}}
			// A portal still bubbles React events up the component tree, into
			// whatever handlers the chat's ancestors have for their own gestures.
			onClick={stop}
			onDoubleClick={stop}
			onTouchStart={stop}
			onTouchMove={stop}
			onTouchEnd={stop}
			onMouseDown={stop}
			onWheel={stop}
		>
			<div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
				<img
					ref={imgRef}
					src={src}
					alt="Expanded"
					className="max-h-full max-w-full object-contain"
					style={{
						transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
						transition: animate ? "transform 200ms ease-out" : "none",
					}}
					onLoad={measureFill}
					draggable={false}
				/>
			</div>
			<div className="absolute right-3 top-3 z-10 flex gap-2">
				{(canFill || zoomed) && (
					<button
						type="button"
						onPointerDown={stop}
						onClick={(e) => {
							e.stopPropagation();
							toggleFill();
						}}
						className={buttonClass}
						aria-label={zoomed ? t("lightbox.fit") : t("lightbox.fill")}
						title={zoomed ? t("lightbox.fit") : t("lightbox.fill")}
					>
						{zoomed ? <Shrink className="h-5 w-5" /> : <Expand className="h-5 w-5" />}
					</button>
				)}
				<button
					type="button"
					onPointerDown={stop}
					onClick={(e) => {
						e.stopPropagation();
						onClose();
					}}
					className={buttonClass}
					aria-label={t("common.close")}
				>
					<X className="h-5 w-5" />
				</button>
			</div>
		</div>,
		document.getElementById("root") ?? document.body,
	);
}
