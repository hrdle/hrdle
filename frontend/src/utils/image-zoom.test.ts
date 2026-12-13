import { describe, expect, test } from 'bun:test';
import {
  clampOffset,
  fillFromStart,
  fillScale,
  IDENTITY_ZOOM,
  isZoomed,
  MAX_SCALE,
  panBy,
  pinchTo,
  toggleZoomAt,
  wheelFactor,
  zoomAt,
} from './image-zoom';

// A 6-frame contact sheet fitted to a portrait phone: 358 wide, 130 tall.
const fit = { w: 358, h: 130 };
const view = { w: 390, h: 760 };

/** Where a fitted point lands on screen under a state. */
const project = (s: { scale: number; x: number; y: number }, u: { x: number; y: number }) => ({
  x: s.x + s.scale * u.x,
  y: s.y + s.scale * u.y,
});

describe('clamping the pan', () => {
  test('an axis smaller than the view stays centred', () => {
    // 130 * 2 = 260 tall in a 760 view; 716 wide, so x is free to move.
    expect(clampOffset({ scale: 2, x: 50, y: 80 }, fit, view)).toEqual({ scale: 2, x: 50, y: 0 });
  });

  test('an axis larger than the view can move only until its edge meets the view', () => {
    // 358 * 2 = 716 wide in a 390 view: 163 either way.
    const s = clampOffset({ scale: 2, x: 1000, y: 0 }, fit, view);
    expect(s.x).toBe(163);
    expect(clampOffset({ scale: 2, x: -1000, y: 0 }, fit, view).x).toBe(-163);
  });
});

describe('zooming about a point', () => {
  test('the point under the cursor stays under it', () => {
    const at = { x: 100, y: 20 };
    const s = zoomAt(IDENTITY_ZOOM, at, 3, fit, view);
    expect(s.scale).toBe(3);
    // The fitted point that was under `at` at scale 1 is `at` itself.
    expect(project(s, at).x).toBeCloseTo(at.x);
    // 390 tall at 3x still fits in 760, so it stays centred rather than following.
    expect(s.y).toBe(0);
  });

  test('scale is held between fit and the maximum', () => {
    expect(zoomAt(IDENTITY_ZOOM, { x: 0, y: 0 }, 50, fit, view).scale).toBe(MAX_SCALE);
    expect(zoomAt({ scale: 3, x: 0, y: 0 }, { x: 0, y: 0 }, 0.2, fit, view)).toEqual(IDENTITY_ZOOM);
  });

  test('zooming back to about 1 lands exactly on fit, not slightly zoomed', () => {
    const s = zoomAt({ scale: 2, x: 100, y: 0 }, { x: 0, y: 0 }, 1.01, fit, view);
    expect(s).toEqual(IDENTITY_ZOOM);
    expect(isZoomed(s)).toBe(false);
  });
});

describe('pinching', () => {
  test('spreading the fingers zooms about their midpoint', () => {
    const start = { state: IDENTITY_ZOOM, mid: { x: 120, y: 0 }, distance: 100 };
    const s = pinchTo(start, { x: 120, y: 0 }, 300, fit, view);
    expect(s.scale).toBeCloseTo(3);
    expect(project(s, { x: 120, y: 0 }).x).toBeCloseTo(120);
  });

  test('moving both fingers pans while zoomed', () => {
    const state = { scale: 3, x: 0, y: 0 };
    const start = { state, mid: { x: 0, y: 0 }, distance: 100 };
    const s = pinchTo(start, { x: 40, y: 0 }, 100, fit, view);
    expect(s.scale).toBe(3);
    expect(s.x).toBeCloseTo(40);
  });

  test('a zero-distance start changes nothing rather than dividing by it', () => {
    const start = { state: IDENTITY_ZOOM, mid: { x: 0, y: 0 }, distance: 0 };
    expect(pinchTo(start, { x: 10, y: 10 }, 50, fit, view)).toEqual(IDENTITY_ZOOM);
  });
});

describe('panning', () => {
  test('a drag moves the image and stops at its edge', () => {
    const s = panBy({ scale: 4, x: 0, y: 0 }, 30, 30, fit, view);
    expect(s.x).toBe(30);
    expect(s.y).toBe(0); // 520 tall fits in 760
    expect(panBy(s, 5000, 0, fit, view).x).toBe((358 * 4 - 390) / 2);
  });
});

describe('double tap', () => {
  test('zooms in around the tap, then back out to fit', () => {
    const at = { x: -150, y: 10 };
    const inState = toggleZoomAt(IDENTITY_ZOOM, at, fit, view);
    expect(inState.scale).toBe(2.5);
    expect(project(inState, at).x).toBeCloseTo(at.x);
    expect(toggleZoomAt(inState, at, fit, view)).toEqual(IDENTITY_ZOOM);
  });
});

describe('wheel', () => {
  test('scrolling up zooms in and down zooms out', () => {
    expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0, false)).toBeLessThan(1);
  });

  test('a trackpad pinch (ctrl+wheel) zooms faster per pixel than a mouse wheel', () => {
    expect(wheelFactor(-10, 0, true)).toBeGreaterThan(wheelFactor(-10, 0, false));
  });

  test('line-mode deltas are converted to pixels', () => {
    expect(wheelFactor(-3, 1, false)).toBeCloseTo(wheelFactor(-48, 0, false));
  });
});

describe('filling the screen', () => {
  test('a wide image on a portrait phone is offered at full height', () => {
    expect(fillScale(fit, view)).toBeCloseTo(760 / 130);
  });

  test('a strip flatter than the maximum zoom is offered at the maximum', () => {
    expect(fillScale({ w: 358, h: 40 }, view)).toBe(MAX_SCALE);
  });

  test('the scale is the one that makes it as tall as the view', () => {
    expect(fillScale({ w: 358, h: 200 }, view)).toBeCloseTo(760 / 200);
  });

  test('an image already close to the screen shape is not offered', () => {
    expect(fillScale({ w: 358, h: 700 }, view)).toBeNull();
  });

  test('filling starts at the left edge of a wide image', () => {
    const s = fillFromStart({ w: 358, h: 200 }, view);
    const left = project(s, { x: -179, y: 0 }).x;
    expect(left).toBeCloseTo(-195);
    expect(s.y).toBe(0);
  });

  test('filling starts at the top edge of a tall image', () => {
    const s = fillFromStart({ w: 100, h: 700 }, { w: 1000, h: 760 });
    expect(project(s, { x: 0, y: -350 }).y).toBeCloseTo(-380);
    expect(s.x).toBe(0);
  });
});
