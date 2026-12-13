/**
 * Geometry for the chat's image lightbox: pinch, pan, wheel and double-tap
 * zoom over an image laid out to fit the screen.
 *
 * Coordinates are relative to the centre of the view. The image is drawn at
 * its fitted size, centred, then `translate(x, y) scale(scale)` about its
 * centre, so a fitted point `u` lands on screen at `offset + scale * u`.
 * Kept free of the DOM so the rules can be tested without one.
 */

export interface ZoomState {
	scale: number;
	x: number;
	y: number;
}

export interface Size {
	w: number;
	h: number;
}

export interface Point {
	x: number;
	y: number;
}

export const IDENTITY_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 };

/** Enough to read one frame of a six-frame contact sheet on a phone. */
export const MAX_SCALE = 8;
export const DOUBLE_TAP_SCALE = 2.5;

/**
 * Below this the image counts as unzoomed: a tap closes it rather than being
 * swallowed, and a drag does nothing. Pinching back to "about 1" should not
 * leave the lightbox stuck one percent zoomed in.
 */
export const ZOOMED_EPSILON = 1.02;

export function isZoomed(state: ZoomState): boolean {
	return state.scale > ZOOMED_EPSILON;
}

export function clampScale(scale: number, max = MAX_SCALE): number {
	return Math.min(Math.max(scale, 1), max);
}

/**
 * Keeps the image covering the view along any axis where it is larger than
 * the view, and centred along any axis where it is not - so a pan never
 * uncovers a black strip that the image could have filled.
 */
export function clampOffset(state: ZoomState, fit: Size, view: Size): ZoomState {
	const limit = (fitted: number, viewLen: number) =>
		Math.max(0, (fitted * state.scale - viewLen) / 2);
	const lx = limit(fit.w, view.w);
	const ly = limit(fit.h, view.h);
	return {
		scale: state.scale,
		// `+ 0` turns the -0 a clamp to 0 can return into 0.
		x: Math.min(Math.max(state.x, -lx), lx) + 0,
		y: Math.min(Math.max(state.y, -ly), ly) + 0,
	};
}

/** Zooms to `scale` keeping the image point under `at` where it is. */
export function zoomAt(
	state: ZoomState,
	at: Point,
	scale: number,
	fit: Size,
	view: Size,
	max = MAX_SCALE,
): ZoomState {
	const next = clampScale(scale, max);
	if (next <= ZOOMED_EPSILON) return IDENTITY_ZOOM;
	const ux = (at.x - state.x) / state.scale;
	const uy = (at.y - state.y) / state.scale;
	return clampOffset(
		{ scale: next, x: at.x - next * ux, y: at.y - next * uy },
		fit,
		view,
	);
}

export interface PinchStart {
	state: ZoomState;
	mid: Point;
	distance: number;
}

/**
 * Two fingers: the image point that was under their midpoint when they landed
 * stays under it, so spreading them zooms and moving them together pans.
 */
export function pinchTo(
	start: PinchStart,
	mid: Point,
	distance: number,
	fit: Size,
	view: Size,
	max = MAX_SCALE,
): ZoomState {
	if (start.distance <= 0) return start.state;
	const scale = clampScale((start.state.scale * distance) / start.distance, max);
	const ux = (start.mid.x - start.state.x) / start.state.scale;
	const uy = (start.mid.y - start.state.y) / start.state.scale;
	return clampOffset(
		{ scale, x: mid.x - scale * ux, y: mid.y - scale * uy },
		fit,
		view,
	);
}

export function panBy(
	state: ZoomState,
	dx: number,
	dy: number,
	fit: Size,
	view: Size,
): ZoomState {
	return clampOffset({ ...state, x: state.x + dx, y: state.y + dy }, fit, view);
}

/** Double tap: in to `DOUBLE_TAP_SCALE` around the tap, or back out to fit. */
export function toggleZoomAt(
	state: ZoomState,
	at: Point,
	fit: Size,
	view: Size,
	max = MAX_SCALE,
): ZoomState {
	if (isZoomed(state)) return IDENTITY_ZOOM;
	return zoomAt(state, at, DOUBLE_TAP_SCALE, fit, view, max);
}

/**
 * One wheel event's zoom factor. A trackpad pinch arrives as a wheel with
 * `ctrlKey` and small deltas, a mouse wheel as large ones in lines or pixels,
 * so the two get different gains.
 */
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
	const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
	const gain = ctrlKey ? 0.01 : 0.0025;
	const clamped = Math.max(-200, Math.min(200, pixels));
	return Math.exp(-clamped * gain);
}

/**
 * The scale at which the fitted image fills the view's other axis: a wide
 * image on a portrait phone fits its width and is a strip; this is the scale
 * at which it is as tall as the screen instead. Null when that is not worth
 * offering - the image's shape is already close to the view's.
 */
export function fillScale(fit: Size, view: Size, max = MAX_SCALE): number | null {
	if (fit.w <= 0 || fit.h <= 0 || view.w <= 0 || view.h <= 0) return null;
	const rx = view.w / fit.w;
	const ry = view.h / fit.h;
	if (Math.max(rx, ry) / Math.min(rx, ry) < 1.3) return null;
	return Math.min(Math.max(rx, ry), max);
}

/**
 * Fill the view's other axis, starting from the image's left or top edge -
 * the start of a contact sheet or a long screenshot - rather than its middle.
 */
export function fillFromStart(fit: Size, view: Size, max = MAX_SCALE): ZoomState {
	const scale = fillScale(fit, view, max);
	if (scale === null) return IDENTITY_ZOOM;
	const wide = fit.w * scale > view.w;
	return clampOffset(
		{
			scale,
			x: wide ? Number.POSITIVE_INFINITY : 0,
			y: wide ? 0 : Number.POSITIVE_INFINITY,
		},
		fit,
		view,
	);
}
