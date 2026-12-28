import { useLayoutEffect, useRef } from "react";
import { type HitKey, keyFor } from "./hit-areas";

/** `?hitAreas` draws them, for checking the guesses on a device. */
export const SHOW_HIT_AREAS = new URLSearchParams(window.location.search).has("hitAreas");

const STEP_PX = 2;

/** Colours each point of the keyboard by the key a press there is for, stronger the likelier that key is. */
export function HitAreas({ keys, spread }: { keys: () => HitKey<HTMLElement>[]; spread: number }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	useLayoutEffect(() => {
		const el = canvas.current;
		const ctx = el?.getContext("2d");
		if (!el || !ctx) return;
		// Drawn at the size the finger meets, whatever a docked keyboard is scaled to.
		const box = el.getBoundingClientRect();
		[el.width, el.height] = [Math.round(box.width), Math.round(box.height)];
		const all = keys();
		const total = all.reduce((sum, k) => sum + k.chance, 0) || 1;
		const colors = new Map(all.map((k, i) => [k.key, `hsl(${(i * 137) % 360} 90% 55% / ${0.15 + (0.6 * k.chance) / total})`]));
		for (let y = 0; y < el.height; y += STEP_PX) {
			for (let x = 0; x < el.width; x += STEP_PX) {
				const key = keyFor(box.left + x + STEP_PX / 2, box.top + y + STEP_PX / 2, all, spread);
				if (!key) continue;
				ctx.fillStyle = colors.get(key) ?? "";
				ctx.fillRect(x, y, STEP_PX, STEP_PX);
			}
		}
	});
	return <canvas ref={canvas} aria-hidden data-hit-areas className="pointer-events-none absolute inset-0 h-full w-full" />;
}
