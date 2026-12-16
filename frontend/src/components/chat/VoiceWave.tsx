import { useEffect, useRef } from "react";
import { drawVoiceWave, waveSwing } from "../../utils/voice-wave";

/** How quickly the wave follows the voice, as a time constant. */
const FOLLOW_MS = 75;

/** The microphone's level as moving light. `level` is read on every frame. */
export function VoiceWave({ level }: { level: () => number }) {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		const g = canvas?.getContext("2d");
		if (!canvas || !g) return;
		// The swing still answers the voice; only the travelling stops.
		const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const start = performance.now();
		let last = start;
		let swing = 0;
		let request = 0;
		const draw = (now: number) => {
			request = requestAnimationFrame(draw);
			swing += (waveSwing(level()) - swing) * (1 - Math.exp(-Math.max(0, now - last) / FOLLOW_MS));
			last = now;
			const { clientWidth: width, clientHeight: height } = canvas;
			const ratio = window.devicePixelRatio || 1;
			if (canvas.width !== Math.round(width * ratio)) {
				canvas.width = Math.round(width * ratio);
				canvas.height = Math.round(height * ratio);
			}
			g.setTransform(ratio, 0, 0, ratio, 0, 0);
			drawVoiceWave(g, {
				width,
				height,
				time: still ? 0 : (now - start) / 1000,
				swing,
				dark: document.documentElement.getAttribute("data-theme") !== "light",
			});
		};
		request = requestAnimationFrame(draw);
		return () => cancelAnimationFrame(request);
	}, [level]);

	return (
		<canvas
			ref={ref}
			className="h-16 min-w-0 flex-1"
			aria-hidden="true"
			data-testid="voice-wave"
		/>
	);
}
