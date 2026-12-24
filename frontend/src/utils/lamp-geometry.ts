/**
 * The lamp band of `public/favicon.svg`, in the icon's own 512 units, so a
 * lamp on screen is the icon's band rather than a drawing of it. The numbers
 * are the ones its comment names: 11 segments, a slit 0.78 x 0.155 of the
 * side, folded by 0.028 of the side into a shallow V dipping at the center.
 * The test checks every segment against the paths in the icon.
 */
const S = 512;
const SLIT_LEFT = 56.32;
const SLIT_WIDTH = 0.78 * S;
const SLIT_TOP = 201.98;
const SLIT_HEIGHT = 0.155 * S;
const FOLD = 0.028 * S;
const CENTER = S / 2;

export const LAMP_SEGMENTS = 11;
const PITCH = SLIT_WIDTH / LAMP_SEGMENTS;
/** The dark between two segments, as the icon leaves it. */
const GAP = PITCH * 0.14;

/** The top edge of the band at x: lowest at the center, where the V dips. */
function topAt(x: number): number {
	return SLIT_TOP + FOLD * (1 - Math.abs(x - CENTER) / (CENTER - SLIT_LEFT));
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Segment i's four corners as a path: top left, top right, bottom right, bottom left. */
export function segmentPath(i: number, dx = 0, dy = 0): string {
	const left = SLIT_LEFT + i * PITCH + GAP / 2;
	const right = left + PITCH - GAP;
	const tl = topAt(left);
	const tr = topAt(right);
	const p = (x: number, y: number) => `${r2(x - dx)} ${r2(y - dy)}`;
	return `M${p(left, tl)}L${p(right, tr)}L${p(right, tr + SLIT_HEIGHT)}L${p(left, tl + SLIT_HEIGHT)}Z`;
}

/** The band's box: the slit across, and down from its edge to the dip's bottom. */
export const BAND_BOX = {
	x: SLIT_LEFT,
	y: SLIT_TOP,
	width: SLIT_WIDTH,
	height: SLIT_HEIGHT + FOLD,
};

/**
 * One segment alone, for a row with no room for eleven. The icon's own
 * segment is 0.39 as wide as it is tall, which at a row's 14px is a 5px
 * hairline nobody reads as a lamp; this one is the mock's 9 by 14, with the
 * top and bottom edges at the band's left-half slope so it still leans like
 * the icon's.
 */
const ONE_ASPECT = 9 / 14;
const ONE_WIDTH = SLIT_HEIGHT * ONE_ASPECT;
const ONE_DROP = (FOLD * ONE_WIDTH) / (CENTER - SLIT_LEFT);
export const ONE_PATH = `M0 0L${r2(ONE_WIDTH)} ${r2(ONE_DROP)}L${r2(ONE_WIDTH)} ${r2(ONE_DROP + SLIT_HEIGHT)}L0 ${r2(SLIT_HEIGHT)}Z`;
export const ONE_BOX = { width: ONE_WIDTH, height: SLIT_HEIGHT + ONE_DROP };

/**
 * The sweep: a head that runs end to end and back, two segments of trail
 * behind it. One period is 2 * (LAMP_SEGMENTS - 1) steps; the value is how
 * lit segment `i` is at step `k`.
 */
export const SWEEP_STEPS = 2 * (LAMP_SEGMENTS - 1);
const TRAIL = [1, 0.45, 0.18];

export function sweepLevel(i: number, k: number): number {
	let level = 0;
	for (let back = 0; back < TRAIL.length; back++) {
		const step = (((k - back) % SWEEP_STEPS) + SWEEP_STEPS) % SWEEP_STEPS;
		const head = step <= LAMP_SEGMENTS - 1 ? step : SWEEP_STEPS - step;
		if (head === i) level = Math.max(level, TRAIL[back]);
	}
	return level;
}

export const CENTER_SEGMENT = (LAMP_SEGMENTS - 1) / 2;
