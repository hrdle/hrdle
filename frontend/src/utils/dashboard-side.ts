import { useSyncExternalStore } from "react";
import { storageKey } from "./app-storage";

/** Which side of the panes the tablet's dashboard sits at, remembered per device. */
export type DashboardSide = "left" | "right";

const SIDE_KEY = storageKey("dashboard-side");
const DEFAULT_SIDE: DashboardSide = "right";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

let side: DashboardSide | null = null;

function currentSide(): DashboardSide {
	if (side) return side;
	try {
		side = localStorage.getItem(SIDE_KEY) === "left" ? "left" : DEFAULT_SIDE;
	} catch {
		side = DEFAULT_SIDE;
	}
	return side;
}

export function setDashboardSide(next: DashboardSide) {
	side = next;
	try {
		localStorage.setItem(SIDE_KEY, next);
	} catch {
		// Kept for this page at least.
	}
	for (const l of listeners) l();
}

export function useDashboardSide(): DashboardSide {
	return useSyncExternalStore(subscribe, currentSide, () => DEFAULT_SIDE);
}

/** The side a panel let go with its centre at `x` settles at. */
export function snapSide(x: number, row: { left: number; right: number }): DashboardSide {
	return x < (row.left + row.right) / 2 ? "left" : "right";
}
