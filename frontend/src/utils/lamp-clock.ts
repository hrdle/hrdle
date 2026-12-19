import { CENTER_SEGMENT, LAMP_SEGMENTS, SWEEP_STEPS, sweepLevel } from "./lamp-geometry";

/**
 * Every moving lamp on the page runs off one clock: the document's timeline.
 * Each lamp's animations are given a start time of 0, so a list of working
 * rows sweeps in step however late each row was drawn. A lamp off screen,
 * or on a hidden page, carries no animation at all, and is put back in step
 * when it returns.
 */
export const SWEEP_PERIOD_MS = 2400;
/** How lit the sweep's head is: a working agent is the dim light on the list. */
const SWEEP_PEAK = 0.72;
const ONE_LOW = 0.28;
const ONE_HIGH = 0.85;

export const LIVE_ATTR = "data-lamp-live";

/** How lit a lone working lamp is at step k: a slow rise and fall. */
export function oneLevel(k: number): number {
	const half = SWEEP_STEPS / 2;
	return ONE_LOW + (ONE_HIGH - ONE_LOW) * (1 - Math.abs(k - half) / half);
}

/** Opacity of a still working lamp: the center lit, nothing else. */
export function stillLevel(i: number): number {
	return i === CENTER_SEGMENT ? SWEEP_PEAK : 0;
}
export const ONE_STILL = (ONE_LOW + ONE_HIGH) / 2;

const pct = (k: number) => `${((k / SWEEP_STEPS) * 100).toFixed(3)}%`;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The sweep as CSS: one keyframe set per segment, held between steps
 * (`step-end`), so the head jumps a segment at a time like a lamp does
 * rather than sliding across them.
 */
export function lampCss(): string {
	const rules: string[] = [];
	const frames = (name: string, level: (k: number) => number) => {
		const stops: string[] = [];
		for (let k = 0; k < SWEEP_STEPS; k++) stops.push(`${pct(k)}{opacity:${r3(level(k))}}`);
		stops.push(`100%{opacity:${r3(level(0))}}`);
		rules.push(`@keyframes ${name}{${stops.join("")}}`);
	};
	const run = (name: string) => `animation:${name} ${SWEEP_PERIOD_MS}ms step-end infinite`;
	const moving: string[] = [];
	for (let i = 0; i < LAMP_SEGMENTS; i++) {
		frames(`lamp-sweep-${i}`, (k) => sweepLevel(i, k) * SWEEP_PEAK);
		moving.push(`[${LIVE_ATTR}] [data-sweep="${i}"]{${run(`lamp-sweep-${i}`)}}`);
	}
	frames("lamp-one", oneLevel);
	moving.push(`[${LIVE_ATTR}] [data-one-sweep]{${run("lamp-one")}}`);
	rules.push(`@media (prefers-reduced-motion: no-preference){${moving.join("")}}`);
	return rules.join("\n");
}

let styleInstalled = false;
function installStyle() {
	if (styleInstalled || typeof document === "undefined") return;
	styleInstalled = true;
	const style = document.createElement("style");
	style.dataset.lampKeyframes = "";
	style.textContent = lampCss();
	document.head.appendChild(style);
}

const onScreen = new WeakMap<Element, boolean>();
const watched = new Set<HTMLElement>();
let observer: IntersectionObserver | null = null;
let listening = false;

function resync(el: HTMLElement) {
	if (typeof el.getAnimations !== "function") return;
	for (const a of el.getAnimations({ subtree: true })) a.startTime = 0;
}

function update(el: HTMLElement) {
	const live = onScreen.get(el) === true && document.visibilityState === "visible";
	if (live === el.hasAttribute(LIVE_ATTR)) return;
	if (live) {
		el.setAttribute(LIVE_ATTR, "");
		resync(el);
	} else {
		el.removeAttribute(LIVE_ATTR);
	}
}

function ensureObservers() {
	if (!observer && typeof IntersectionObserver !== "undefined") {
		observer = new IntersectionObserver((entries) => {
			for (const e of entries) {
				onScreen.set(e.target, e.isIntersecting);
				update(e.target as HTMLElement);
			}
		});
	}
	if (!listening && typeof document !== "undefined") {
		listening = true;
		document.addEventListener("visibilitychange", () => {
			for (const el of watched) update(el);
		});
		// Motion allowed again while the page is open: the sweep's animations
		// are made then, at that moment's time, so put them back on the clock.
		window.matchMedia?.("(prefers-reduced-motion: no-preference)").addEventListener?.("change", () => {
			for (const el of watched) if (el.hasAttribute(LIVE_ATTR)) resync(el);
		});
	}
}

/**
 * Run a lamp's sweep while it can be seen. Returns the function that stops
 * watching it. Called again for the same element after its lit segments
 * change, so new animations join the clock too.
 */
export function watchLamp(el: HTMLElement): () => void {
	installStyle();
	ensureObservers();
	if (!observer) {
		// No observer to say it is off screen: treat it as on screen.
		onScreen.set(el, true);
	}
	watched.add(el);
	observer?.observe(el);
	if (el.hasAttribute(LIVE_ATTR)) resync(el);
	else update(el);
	return () => {
		watched.delete(el);
		observer?.unobserve(el);
	};
}
