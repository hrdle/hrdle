import { createContext, useContext, useEffect, useId } from "react";

/**
 * Where a field's keyboard goes when the layout places it over the panes (a
 * tablet, a phone held sideways) rather than under the field: the chat's
 * composer draws its keyboard into the same slot the terminal's sits in.
 */
export interface DockedKeyboardHost {
	/** The slot's element, once the slot is up. */
	el: HTMLElement | null;
	/** Asks for the slot, or gives it back. */
	claim: (id: string, on: boolean) => void;
}

export const DockedKeyboardHostContext = createContext<DockedKeyboardHost | null>(null);

/**
 * The element to draw a keyboard into while `wanted`, or null where it is
 * drawn under its field: there is no slot, or it is not up yet.
 */
export function useDockedKeyboard(wanted: boolean): { docked: boolean; el: HTMLElement | null } {
	const host = useContext(DockedKeyboardHostContext);
	const id = useId();
	const claim = host?.claim;
	useEffect(() => {
		if (!claim || !wanted) return;
		claim(id, true);
		return () => claim(id, false);
	}, [claim, id, wanted]);
	return { docked: !!host, el: wanted ? (host?.el ?? null) : null };
}
