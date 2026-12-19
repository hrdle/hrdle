import type { Modifier } from "./qwerty";
import type { Modifiers } from "./terminal-keys";

/** Off, for the next key only, or held until pressed again. */
export type Latch = "off" | "once" | "locked";

interface ModifierState {
	latch: Latch;
	/** A finger is on the key now. */
	held: boolean;
	/** Another key was typed while it was held: the hold was the whole use. */
	used: boolean;
	/** The latch when the finger went down, which the release steps on from. */
	before: Latch;
}

export type Latches = Record<Modifier, ModifierState>;

const IDLE: ModifierState = { latch: "off", held: false, used: false, before: "off" };

export function noLatches(): Latches {
	return { ctrl: IDLE, alt: IDLE, shift: IDLE };
}

/** A modifier takes effect as it goes down, so a key typed while it is held gets it. */
export function modifierDown(l: Latches, m: Modifier): Latches {
	const s = l[m];
	return {
		...l,
		[m]: { latch: s.latch === "off" ? "once" : s.latch, held: true, used: false, before: s.latch },
	};
}

/**
 * Letting go: held through another key, it was a chord and lets go too.
 * Otherwise a tap steps on: off, next key only, kept, off.
 */
export function modifierUp(l: Latches, m: Modifier): Latches {
	const s = l[m];
	// A press that never went down (assistive technology's click) is a tap.
	const before = s.held ? s.before : s.latch;
	const latch: Latch = s.held && s.used ? "off" : before === "off" ? "once" : before === "once" ? "locked" : "off";
	return { ...l, [m]: { latch, held: false, used: false, before: latch } };
}

/**
 * The finger was taken off the key by the system (a swipe from the screen's
 * edge, a palm): no tap was made, so it goes back to what it was, unless a
 * key was typed through it.
 */
export function modifierCancel(l: Latches, m: Modifier): Latches {
	const s = l[m];
	if (!s.held) return l;
	const latch: Latch = s.used ? "off" : s.before;
	return { ...l, [m]: { latch, held: false, used: false, before: latch } };
}

/** After a key went out with the modifiers: a held one stays for the chord, a one-key one is spent. */
export function afterKey(l: Latches): Latches {
	const step = (s: ModifierState): ModifierState =>
		s.held ? { ...s, used: true } : s.latch === "once" ? { ...s, latch: "off" } : s;
	return { ctrl: step(l.ctrl), alt: step(l.alt), shift: step(l.shift) };
}

export function activeModifiers(l: Latches): Modifiers {
	return {
		ctrl: l.ctrl.latch !== "off",
		alt: l.alt.latch !== "off",
		shift: l.shift.latch !== "off",
	};
}
