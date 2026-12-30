let latest = 0;

/** Counts a session being picked. One that takes time to come back compares
 *  the answer with `isLatestChoice`, to leave alone what was picked meanwhile. */
export function chooseSession(): number {
	return ++latest;
}

export function isLatestChoice(choice: number): boolean {
	return choice === latest;
}

/**
 * For a session picked now and opened, by the function returned, once a server
 * has answered. Opening counts as a choice, which would make this one look
 * newer than one picked while it waited.
 */
export function openLater(): (open: () => void) => void {
	const asked = latest;
	return (open) => {
		const newest = latest;
		open();
		if (newest !== asked) latest = newest;
	};
}
