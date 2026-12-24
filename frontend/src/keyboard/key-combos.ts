import type { KeyComboUse } from "../../../shared/key-combos";
import { API_BASE, authFetch } from "../services/api";
import type { Modifiers, NamedKey } from "./terminal-keys";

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

/**
 * Tells the server the page came from which combination was used, for finding
 * the ones worth a button. One lost to a bad connection is only a count.
 */
export function countCombo(use: KeyComboUse): void {
	authFetch(`${API_BASE}/api/keyboard/combos`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(use),
	}).catch(() => {});
}
