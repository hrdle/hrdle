let unasked = false;

/** For a page that goes whatever is on it, as a logout does. */
export function leaveUnasked(): void {
	unasked = true;
}

export function leavingUnasked(): boolean {
	return unasked;
}

/**
 * Has the browser ask before the page goes while `unsaved` says so, until the
 * returned function is called. It asks in its own words, and a phone may end
 * the page without asking.
 */
export function askBeforeLeaving(unsaved: () => boolean): () => void {
	const ask = (e: BeforeUnloadEvent) => {
		if (!unasked && unsaved()) e.preventDefault();
	};
	window.addEventListener("beforeunload", ask);
	return () => window.removeEventListener("beforeunload", ask);
}
