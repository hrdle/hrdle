import { useEffect, useRef, useState } from "react";
import {
	drawCountdown,
	drawScan,
	drawSent,
	drawStillLine,
	drawVoiceWave,
	readWavePalette,
	type WavePalette,
	waveSwing,
} from "../../utils/voice-wave";

/** How quickly the wave follows the voice, as a time constant. */
const FOLLOW_MS = 75;

/**
 * What the light shows: the voice as it is heard, the microphone open with
 * nothing heard, the words being written down, the draft running out before it
 * goes, and the words gone.
 */
export type WaveStage = "voice" | "still" | "scan" | "countdown" | "sent";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function useReducedMotion(): boolean {
	const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED_MOTION).matches);
	useEffect(() => {
		const query = window.matchMedia(REDUCED_MOTION);
		const onChange = () => setReduced(query.matches);
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	}, []);
	return reduced;
}

/**
 * The dictation's light, one stage at a time. With reduced motion, only what
 * moves by the clock stops: each stage is still drawn when it begins, and the
 * voice still swings the wave, since that is the voice and not the clock. The
 * countdown is the one clock left running.
 *
 * A stage that does not move is drawn once, and again only when the canvas
 * changes size or the theme changes - a microphone can be left open for hours.
 */
export function VoiceWave({
	stage,
	level,
	durationMs = 0,
	onDone,
	className = "flex h-16 min-w-0 flex-1",
}: {
	stage: WaveStage;
	/** The microphone's level, read on every frame of `voice`. */
	level?: () => number;
	/** How long `countdown` and `sent` run. */
	durationMs?: number;
	/** `sent` has run its course. */
	onDone?: () => void;
	className?: string;
}) {
	const ref = useRef<HTMLCanvasElement>(null);
	const reduced = useReducedMotion();
	const latest = useRef({ level, onDone });
	latest.current = { level, onDone };

	useEffect(() => {
		const canvas = ref.current;
		const g = canvas?.getContext("2d");
		if (!canvas || !g) return;
		const start = performance.now();
		let last = start;
		let swing = 0;
		let request = 0;
		// Read again only when the theme changes, not on every frame.
		let paletteOf: string | null = null;
		let palette: WavePalette | null = null;
		const readPalette = (): WavePalette => {
			const root = document.documentElement;
			const current = root.getAttribute("data-palette");
			if (!palette || current !== paletteOf) {
				const style = getComputedStyle(root);
				palette = readWavePalette((name) => style.getPropertyValue(name));
				paletteOf = current;
			}
			return palette;
		};

		/** Draws the frame for `now`, and answers whether another is wanted. */
		const paint = (now: number): boolean => {
			const { clientWidth: width, clientHeight: height } = canvas;
			const ratio = window.devicePixelRatio || 1;
			if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
				canvas.width = Math.round(width * ratio);
				canvas.height = Math.round(height * ratio);
			}
			g.setTransform(ratio, 0, 0, ratio, 0, 0);
			const frame = { width, height, palette: readPalette() };
			const ran = now - start;
			const spent = durationMs > 0 ? Math.min(1, ran / durationMs) : 1;
			switch (stage) {
				case "voice": {
					const heard = latest.current.level?.() ?? 0;
					swing += (waveSwing(heard) - swing) * (1 - Math.exp(-Math.max(0, now - last) / FOLLOW_MS));
					last = now;
					drawVoiceWave(g, { ...frame, time: reduced ? 0 : ran / 1000, swing });
					return true;
				}
				case "still":
					drawStillLine(g, frame);
					return false;
				case "scan":
					drawScan(g, { ...frame, time: reduced ? null : ran / 1000 });
					return !reduced;
				// Runs under reduced motion too: the time left to stop it is the
				// information, not an ornament, and it is one plain line shortening.
				case "countdown":
					drawCountdown(g, { ...frame, left: 1 - spent });
					return spent < 1;
				case "sent":
					drawSent(g, { ...frame, done: reduced ? null : spent });
					return !reduced && spent < 1;
			}
		};

		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			latest.current.onDone?.();
		};
		const loop = (now: number) => {
			if (paint(now)) request = requestAnimationFrame(loop);
			else if (stage === "sent" && !reduced) finish();
		};
		request = requestAnimationFrame(loop);

		// What stands still is drawn again when it would otherwise be stale.
		const redraw = () => {
			cancelAnimationFrame(request);
			request = requestAnimationFrame(loop);
		};
		const resized = new ResizeObserver(redraw);
		resized.observe(canvas);
		const themed = new MutationObserver(redraw);
		themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-palette"] });
		// Still, the lamp at the button is shown as long as its run would have lasted.
		const done = stage === "sent" && reduced ? setTimeout(finish, durationMs) : null;
		return () => {
			cancelAnimationFrame(request);
			resized.disconnect();
			themed.disconnect();
			if (done) clearTimeout(done);
		};
	}, [stage, reduced, durationMs]);

	return (
		// aria-hidden on the wrapper: on the canvas itself the linter counts it as focusable.
		// A span, because the countdown sits inside a button.
		<span className={className} aria-hidden="true">
			<canvas ref={ref} className="h-full w-full" data-testid="voice-wave" data-stage={stage} />
		</span>
	);
}
