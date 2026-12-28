/**
 * Which key a press is for: the one under the finger, unless it is near an
 * edge and the key beyond that edge is the likelier one. The keys look the
 * same; only the edges between them move.
 */

export interface HitKey<T = unknown> {
	key: T;
	left: number;
	top: number;
	right: number;
	bottom: number;
	/** How likely it is the one meant, before the finger lands. */
	chance: number;
}

/**
 * How far a finger is taken to land from where it aims, in px, as the standard
 * deviation each way: about 1.6mm at a phone's 160 px to the inch. The larger,
 * the further a likely key reaches. The strong ones are as far as
 * `scripts/simulate-key-hits.ts` still finds fewer wrong keys for a finger 15px
 * off; the English guesses are the poorer, and go wrong sooner.
 */
export const spreadOf = (strong: boolean, kana: boolean) => (strong ? (kana ? 16 : 13) : 10);
/** An edge moves at most this share of the key it moves into, so the middle half of a key is always its own. */
const MAX_SHARE = 0.25;
/** Nor further than this, on a key large enough to be hit without help. */
const MAX_PX = 14;
/** Shared evenly by the keys whatever is expected: nothing is ever ruled out. */
const UNEXPECTED = 0.1;
/** The gap between two keys, at its widest. */
const GAP_PX = 8;

const outside = (at: number, from: number, to: number) => Math.max(from - at, at - to, 0);

/**
 * `keys` are those whose edges may move. Null where the press is on none of
 * them, nor between two: a key left out keeps all of its own area.
 *
 * The finger's landing is taken as a normal distribution around a key's
 * middle. Between two keys of one size, comparing its squares comes to how far
 * the press is past the edge times how far apart the middles are; measured so,
 * keys equally likely leave every edge where it is drawn, in rows that are
 * staggered too.
 */
export function keyFor<T>(x: number, y: number, keys: readonly HitKey<T>[], spread = spreadOf(false, false)): T | null {
	const near = keys.map((k) => ({ k, dx: outside(x, k.left, k.right), dy: outside(y, k.top, k.bottom) }));
	const own = near.find((n) => n.dx === 0 && n.dy === 0);
	const beside = own ? [own] : near.filter((n) => n.dx < GAP_PX && n.dy < GAP_PX);
	if (!own && (beside.length < 2 || !within(x, y, keys))) return null;
	const total = keys.reduce((sum, k) => sum + k.chance, 0);
	if (!total) return own?.k.key ?? null;

	const reach = (size: number) => Math.min(size * MAX_SHARE, MAX_PX);
	let best: HitKey<T> | null = null;
	let bestScore = Number.NEGATIVE_INFINITY;
	for (const { k, dx, dy } of near) {
		const width = k.right - k.left;
		const height = k.bottom - k.top;
		// Into the key it is drawn on, whose size is what is not to be used up.
		const [maxX, maxY] = own ? [reach(own.k.right - own.k.left), reach(own.k.bottom - own.k.top)] : [0, 0];
		const [gapX, gapY] = own ? [gapBetween(own.k.left, own.k.right, k.left, k.right), gapBetween(own.k.top, own.k.bottom, k.top, k.bottom)] : [0, 0];
		if (own ? dx >= maxX + gapX || dy >= maxY + gapY : dx >= GAP_PX || dy >= GAP_PX) continue;
		// An edge is in the middle of the gap. In the gap itself both keys are measured, so each counts half.
		const away = own ? Math.max(0, dx - gapX / 2) * width + Math.max(0, dy - gapY / 2) * height : (dx * width + dy * height) / 2;
		const chance = ((1 - UNEXPECTED) * k.chance) / total + UNEXPECTED / keys.length;
		const score = Math.log(chance) - away / spread ** 2;
		if (score > bestScore) [best, bestScore] = [k, score];
	}
	return best?.key ?? null;
}

/** Not past the outermost of them, where the gaps lead between other keys. */
const within = (x: number, y: number, keys: readonly HitKey[]) =>
	keys.some((k) => x >= k.left) && keys.some((k) => x <= k.right) && keys.some((k) => y >= k.top) && keys.some((k) => y <= k.bottom);

const gapBetween = (from: number, to: number, otherFrom: number, otherTo: number) => {
	const gap = Math.max(otherFrom - to, from - otherTo, 0);
	// Beyond the next key, there is another one's area between.
	return gap < GAP_PX ? gap : 0;
};
