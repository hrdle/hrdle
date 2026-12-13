import type { GlassesBatterySample, GlassesBatteryStatus } from "../../../shared/types";

/** How far a shown level is from being measured now. */
export type BatteryFreshness = "live" | "recent" | "stale" | "old";

/** Why there is no live level: the app is closed, or it is open and the
 *  glasses are not linked to the phone. */
export type BatteryAbsence = "appClosed" | "glassesUnlinked";

export type BatteryView =
	| { kind: "live"; level: number; charging?: boolean }
	| {
			kind: "lastKnown";
			level: number;
			at: string;
			freshness: Exclude<BatteryFreshness, "live">;
			absence: BatteryAbsence;
	  }
	| { kind: "unknown"; absence: BatteryAbsence };

const STALE_MS = 30 * 60 * 1000;
const OLD_MS = 3 * 60 * 60 * 1000;

export function freshnessOf(at: string, now: number): Exclude<BatteryFreshness, "live"> {
	const age = now - Date.parse(at);
	if (!(age < OLD_MS)) return "old";
	return age < STALE_MS ? "recent" : "stale";
}

/**
 * What the battery card shows. A last reading is shown as the level, dated,
 * rather than as "unknown" beside it: someone wearing the glasses reads
 * "unknown" as the card being broken, when the level is simply as old as the
 * last time the glasses app was open. Charging is not carried over, since a
 * past "charging" says nothing about now.
 */
export function batteryView(status: GlassesBatteryStatus, now: number = Date.now()): BatteryView {
	if (status.level !== undefined) {
		return { kind: "live", level: status.level, charging: status.charging };
	}
	const absence: BatteryAbsence = status.appConnected ? "glassesUnlinked" : "appClosed";
	const k = status.lastKnown;
	if (!k) return { kind: "unknown", absence };
	return { kind: "lastKnown", level: k.level, at: k.at, freshness: freshnessOf(k.at, now), absence };
}

export interface BatteryTrace {
	/** Each unbroken stretch, as step points (epoch ms, level), clipped to the window. */
	runs: Array<Array<{ at: number; level: number }>>;
	/** Stretches where the glasses were charging, clipped to the window. */
	charging: Array<{ from: number; to: number }>;
}

/**
 * The graph's lines from the stored samples. A level holds until the next
 * sample, so a run is drawn as steps; it ends at a break, or at `to` when the
 * glasses are reporting now, and otherwise at its own last sample.
 */
export function batteryTrace(
	history: GlassesBatterySample[],
	window: { from: number; to: number },
	live: boolean,
): BatteryTrace {
	const runs: BatteryTrace["runs"] = [];
	const charging: BatteryTrace["charging"] = [];
	let run: Array<{ at: number; level: number }> | null = null;
	let chargeFrom: number | null = null;
	const endCharge = (at: number) => {
		if (chargeFrom !== null) charging.push({ from: chargeFrom, to: at });
		chargeFrom = null;
	};

	for (const s of history) {
		if (s.level === null) {
			if (run) run.push({ at: s.at, level: run[run.length - 1].level });
			run = null;
			endCharge(s.at);
			continue;
		}
		if (run) {
			run.push({ at: s.at, level: run[run.length - 1].level });
			run.push({ at: s.at, level: s.level });
		} else {
			run = [{ at: s.at, level: s.level }];
			runs.push(run);
		}
		if (s.charging && chargeFrom === null) chargeFrom = s.at;
		if (!s.charging) endCharge(s.at);
	}
	const openEnd = run && live ? window.to : (run?.[run.length - 1].at ?? window.to);
	if (run && live) run.push({ at: window.to, level: run[run.length - 1].level });
	endCharge(openEnd);

	return {
		runs: runs.map((r) => clipRun(r, window.from)).filter((r) => r.length > 0),
		charging: charging
			.filter((c) => c.to > window.from)
			.map((c) => ({ from: Math.max(c.from, window.from), to: c.to })),
	};
}

/** A run with what lies before `from` folded into its level at `from`. */
function clipRun(run: Array<{ at: number; level: number }>, from: number) {
	if (run[run.length - 1].at < from) return [];
	let firstInside = run.findIndex((p) => p.at >= from);
	if (firstInside > 0) firstInside -= 1;
	return run.slice(firstInside).map((p) => (p.at < from ? { at: from, level: p.level } : p));
}
