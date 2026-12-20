import type { UsageSnapshot } from "../../../../shared/types";
import { filterToCurrentCycle } from "../../../../shared/usage-cycle";

export type CycleField = "fiveHour" | "sevenDay";

const HOUR = 60 * 60 * 1000;

export const CYCLE_MS: Record<CycleField, number> = {
	fiveHour: 5 * HOUR,
	sevenDay: 7 * 24 * HOUR,
};

/**
 * How far back "recent" looks. A twentieth of the cycle: long enough that a
 * whole-percent step in utilization is not read as a burst, short enough to
 * tell this hour from the cycle's average.
 */
export const RECENT_WINDOW_MS: Record<CycleField, number> = {
	fiveHour: 15 * 60 * 1000,
	sevenDay: 10 * HOUR,
};

/**
 * The least of the window the oldest sample in it must reach back. Samples are
 * only written while someone has the dashboard open, so just after opening it
 * the window holds a minute of readings, and a 1% step over a minute reads as
 * a pace of 15x.
 */
const RECENT_MIN_SPAN = 0.5;

/** The point the projection ends at: a time in the cycle and a utilization. */
export interface Projection {
	/** True when the average pace reaches 100% before the cycle resets. */
	hits: boolean;
	/** Where the projection ends, as a share of the cycle (0..1). */
	endRatio: number;
	/** Utilization at `endRatio`: 100 when it hits, the value at reset otherwise. */
	endUtilization: number;
	/** The wall-clock time of `endRatio`. */
	at: number;
}

export interface CycleReading {
	cycleStart: number;
	resetAt: number;
	/** Now, as a share of the cycle (0..1). */
	nowRatio: number;
	/**
	 * The reading is from a cycle that has since reset. Codex's figures are
	 * whatever its last turn wrote, so this is a reading from yesterday, and
	 * its 100% is not today's.
	 */
	expired: boolean;
	/** Snapshots belonging to this cycle, oldest first. */
	snapshots: UsageSnapshot[];
	/**
	 * Utilization per elapsed share against the even pace (100% spread over the
	 * whole cycle). 1 is exactly on pace. Null before any of the cycle has gone.
	 */
	averagePace: number | null;
	/** The same over the recent window. Null when the window holds no reading old enough. */
	recentPace: number | null;
	/** Null when there is nothing to project from (nothing used yet, or the limit already reached). */
	projection: Projection | null;
}

export function readCycle(
	field: CycleField,
	snapshots: UsageSnapshot[],
	utilization: number,
	resetsAt: string,
	now: number,
): CycleReading | null {
	const resetAt = new Date(resetsAt).getTime();
	if (!Number.isFinite(resetAt)) return null;
	const duration = CYCLE_MS[field];
	const cycleStart = resetAt - duration;
	const nowRatio = Math.min(Math.max((now - cycleStart) / duration, 0), 1);
	const current = filterToCurrentCycle(snapshots, field, cycleStart, now);

	const averagePace = nowRatio > 0 ? utilization / (nowRatio * 100) : null;

	return {
		cycleStart,
		resetAt,
		nowRatio,
		expired: now >= resetAt,
		snapshots: current,
		averagePace,
		recentPace: recentPace(field, current, utilization, cycleStart, now),
		projection: project(utilization, nowRatio, cycleStart, duration),
	};
}

/**
 * The cycle's average pace carried forward from now. The headline time comes
 * from here, and the recent pace sits beside it rather than replacing it: a
 * burst a quarter of an hour long says little about the next three hours.
 */
function project(
	utilization: number,
	nowRatio: number,
	cycleStart: number,
	duration: number,
): Projection | null {
	if (utilization <= 0 || utilization >= 100 || nowRatio <= 0) return null;
	const perCycle = utilization / nowRatio;
	if (perCycle > 100) {
		const hitRatio = 100 / perCycle;
		return {
			hits: true,
			endRatio: hitRatio,
			endUtilization: 100,
			at: cycleStart + hitRatio * duration,
		};
	}
	return {
		hits: false,
		endRatio: 1,
		endUtilization: perCycle,
		at: cycleStart + duration,
	};
}

function recentPace(
	field: CycleField,
	snapshots: UsageSnapshot[],
	utilization: number,
	cycleStart: number,
	now: number,
): number | null {
	const window = RECENT_WINDOW_MS[field];
	const from = now - window;
	// A cycle that began inside the window began at 0%, which is a reading as
	// good as any written down.
	let base: { ts: number; utilization: number } | null =
		cycleStart >= from ? { ts: cycleStart, utilization: 0 } : null;
	if (!base) {
		for (const snap of snapshots) {
			const ts = new Date(snap.timestamp).getTime();
			if (ts >= from && ts <= now) {
				base = { ts, utilization: snap[field].utilization };
				break;
			}
		}
	}
	if (!base) return null;
	const span = now - base.ts;
	if (span < window * RECENT_MIN_SPAN) return null;
	const even = (100 * span) / CYCLE_MS[field];
	return Math.max(0, utilization - base.utilization) / even;
}

/** "14:01" in the reader's clock. */
export function formatClock(ms: number, locale: string): string {
	return new Date(ms).toLocaleTimeString(locale, {
		hour: "2-digit",
		minute: "2-digit",
		// Not hour12: false, which en-US renders as "24:05" past midnight.
		hourCycle: "h23",
	});
}

/** "Fri" / "金", in the UI's language. */
export function formatWeekday(ms: number, locale: string): string {
	return new Date(ms).toLocaleDateString(locale, { weekday: "short" });
}

/**
 * A time inside the cycle, as precise as the cycle needs: the clock alone for
 * 5h, which never spans more than one evening, and the weekday with it for 7d.
 */
export function formatCycleTime(
	field: CycleField,
	ms: number,
	locale: string,
): string {
	const clock = formatClock(ms, locale);
	return field === "fiveHour" ? clock : `${formatWeekday(ms, locale)} ${clock}`;
}

/** 1.13x; the recent pace one decimal less, since it moves in whole-percent steps. */
export function formatPace(pace: number | null, digits: number): string {
	return pace === null || !Number.isFinite(pace) ? "—" : `${pace.toFixed(digits)}×`;
}

export interface AxisTick {
	ratio: number;
	label: string;
	/** The tick at now, set brighter than the rest. */
	now?: boolean;
	anchor: "start" | "middle" | "end";
}

/**
 * Where the x axis is labelled. 5h: when the cycle began, now and the reset,
 * dropping an edge label that now would collide with. 7d: each day boundary
 * from the start, by weekday; now is the vertical rule, not a label, because
 * eight weekdays already fill the row.
 */
export function axisTicks(
	field: CycleField,
	reading: Pick<CycleReading, "cycleStart" | "resetAt" | "nowRatio">,
	locale: string,
	/** The least distance, as a share of the plot, two labels can sit apart. */
	minGap: number,
): AxisTick[] {
	const { cycleStart, resetAt, nowRatio } = reading;
	if (field === "sevenDay") {
		const day = 24 * HOUR;
		return Array.from({ length: 8 }, (_, i) => ({
			ratio: i / 7,
			label: formatWeekday(cycleStart + i * day, locale),
			anchor: i === 0 ? "start" : i === 7 ? "end" : "middle",
		}));
	}
	const now = cycleStart + nowRatio * CYCLE_MS[field];
	const ticks: AxisTick[] = [];
	if (nowRatio >= minGap) {
		ticks.push({ ratio: 0, label: formatClock(cycleStart, locale), anchor: "start" });
	}
	ticks.push({
		ratio: nowRatio,
		label: formatClock(now, locale),
		now: true,
		anchor: nowRatio < minGap ? "start" : 1 - nowRatio < minGap ? "end" : "middle",
	});
	if (1 - nowRatio >= minGap) {
		ticks.push({ ratio: 1, label: formatClock(resetAt, locale), anchor: "end" });
	}
	return ticks;
}
