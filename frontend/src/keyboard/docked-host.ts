import { useEffect, useId, useSyncExternalStore } from "react";

/**
 * Where a field's keyboard goes when the layout places it over the panes (a
 * tablet, a phone held sideways) rather than under the field: the chat's
 * composer, and any other field inside a pane, draw their keyboard into the
 * slot the terminal's sits in. A store rather than a context, because some of
 * those fields are drawn by a part of the app outside the layout.
 */
export interface DockedKeyboardHost {
	/** The slot's element, once the slot is up. */
	el: HTMLElement | null;
	/** Asks for the slot, or gives it back. */
	claim: (id: string, on: boolean) => void;
}

let current: DockedKeyboardHost | null = null;
const listeners = new Set<() => void>();

export function publishDockedKeyboardHost(host: DockedKeyboardHost | null): void {
	if (current === host) return;
	current = host;
	for (const l of listeners) l();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useDockedKeyboardHost(): DockedKeyboardHost | null {
	return useSyncExternalStore(subscribe, () => current, () => null);
}

/**
 * The element to draw a keyboard into while `wanted`, or null where it is
 * drawn under its field: there is no slot, or it is not up yet.
 */
export function useDockedKeyboard(wanted: boolean): { docked: boolean; el: HTMLElement | null } {
	const host = useDockedKeyboardHost();
	const id = useId();
	const claim = host?.claim;
	useEffect(() => {
		if (!claim || !wanted) return;
		claim(id, true);
		return () => claim(id, false);
	}, [claim, id, wanted]);
	return { docked: !!host, el: wanted ? (host?.el ?? null) : null };
}
