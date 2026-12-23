import type { KeyComboUse } from "../../../shared/key-combos";
import { API_BASE, authFetch } from "../services/api";
import type { Modifiers, NamedKey } from "./terminal-keys";

/** A held key repeats every 70ms: one use, however long it is held. */
const SAME_USE_MS = 300;

const NAMES: Partial<Record<NamedKey, string>> = { tab: "Tab", left: "Left", right: "Right", up: "Up", down: "Down" };

/** The combination a named key makes with the modifiers held, or null where it is not one that is counted. */
export function comboOf(named: NamedKey, { ctrl, shift }: Pick<Modifiers, "ctrl" | "shift">): string | null {
	const name = NAMES[named];
	if (!name || (!ctrl && !shift)) return null;
	return `${ctrl ? "C-" : ""}${shift ? "S-" : ""}${name}`;
}

export function controlCombo(char: string): string {
	return `C-${char === " " ? "Space" : char.toLowerCase()}`;
}

export function comboCounter(send: (use: KeyComboUse) => void, now = () => performance.now()) {
	let last = { combo: "", at: Number.NEGATIVE_INFINITY };
	return (use: KeyComboUse) => {
		const at = now();
		const held = use.combo === last.combo && at - last.at < SAME_USE_MS;
		last = { combo: use.combo, at };
		if (!held) send(use);
	};
}

/**
 * Tells the server the page came from which combination was used, for finding
 * the ones worth a button. One lost to a bad connection is only a count.
 */
export const countCombo = comboCounter((use) => {
	authFetch(`${API_BASE}/api/keyboard/combos`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(use),
	}).catch(() => {});
});
