import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether the main's chat is on screen, for the tour: a first visit lands on
 * it, and a tour of the terminal's buttons over a chat points at nothing.
 */
let shown = 0;
const listeners = new Set<() => void>();

function emit() {
	for (const l of listeners) l();
}

export function useMarkMainChat(on: boolean): void {
	useEffect(() => {
		if (!on) return;
		shown++;
		emit();
		return () => {
			shown--;
			emit();
		};
	}, [on]);
}

export function useMainChatOnScreen(): boolean {
	return useSyncExternalStore(
		(l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		() => shown > 0,
	);
}
