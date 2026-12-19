import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lampCss, oneLevel } from "./lamp-clock";
import { CENTER_SEGMENT, LAMP_SEGMENTS, SWEEP_STEPS, segmentPath, sweepLevel } from "./lamp-geometry";

const numbers = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe("lamp geometry", () => {
	test("each segment the icon draws is where the band puts it", () => {
		const svg = readFileSync(join(import.meta.dir, "../../public/favicon.svg"), "utf8");
		// The red fills are the segments the icon lights; the pale ones are their cores.
		const drawn = [...svg.matchAll(/<path d="([^"]+)" fill="rgb\(255,39,24\)"/g)].map((m) => m[1]);
		expect(drawn.length).toBe(7);
		for (const d of drawn) {
			const want = numbers(d);
			const i = Math.round((want[0] - 56.32) / ((0.78 * 512) / LAMP_SEGMENTS));
			const got = numbers(segmentPath(i));
			expect(got.length).toBe(want.length);
			for (const [k, n] of got.entries()) expect(Math.abs(n - want[k])).toBeLessThan(0.02);
		}
	});
});

describe("sweep", () => {
	test("one head at every step, running end to end and back", () => {
		const heads: number[] = [];
		for (let k = 0; k < SWEEP_STEPS; k++) {
			const lit = Array.from({ length: LAMP_SEGMENTS }, (_, i) => sweepLevel(i, k));
			expect(lit.filter((l) => l === 1).length).toBe(1);
			heads.push(lit.indexOf(1));
		}
		expect(heads).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
	});

	test("the trail follows behind the head, never ahead of it", () => {
		// Moving right at step 5: head on 5, trail on 4 and 3, nothing on 6.
		expect(sweepLevel(5, 5)).toBe(1);
		expect(sweepLevel(4, 5)).toBeGreaterThan(sweepLevel(3, 5));
		expect(sweepLevel(3, 5)).toBeGreaterThan(0);
		expect(sweepLevel(6, 5)).toBe(0);
		// Moving left at step 15: head on 5, trail on 6.
		expect(sweepLevel(5, 15)).toBe(1);
		expect(sweepLevel(6, 15)).toBeGreaterThan(0);
		expect(sweepLevel(4, 15)).toBe(0);
	});

	test("both ends are never lit together, so a sweep cannot read as Needs you", () => {
		for (let k = 0; k < SWEEP_STEPS; k++) {
			expect(sweepLevel(0, k) > 0 && sweepLevel(LAMP_SEGMENTS - 1, k) > 0).toBe(false);
		}
	});

	test("the center is the segment a still lamp lights", () => {
		expect(CENTER_SEGMENT).toBe(5);
	});

	test("the moving rules apply only where motion is allowed", () => {
		const css = lampCss();
		const media = css.indexOf("@media (prefers-reduced-motion: no-preference)");
		expect(media).toBeGreaterThan(-1);
		expect(css.slice(0, media)).not.toContain("animation:");
		expect(css).toContain("step-end infinite");
		expect(oneLevel(SWEEP_STEPS / 2)).toBeGreaterThan(oneLevel(0));
	});
});
