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

/**
 * How much of the cycle has to have gone before its average says anything.
 * Utilization arrives in whole percents, so a minute into a cycle 1% reads as
 * a pace of 3x and an amber "100% at" that the next minute takes back.
 */
export const MIN_ELAPSED = 0.05;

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
	 * whole cycle). 1 is exactly on pace. Null before `MIN_ELAPSED` of the cycle
	 * has gone.
	 */
	averagePace: number | null;
	/** The same over the recent window. Null when the window holds no reading old enough. */
	recentPace: number | null;
	/** Null too early in the cycle to say, or with the limit already reached. */
	projection: Projection | null;
}

/**
 * Null when no cycle is running. Anthropic reports `resets_at: null` once the
 * account has been idle past the window, and the next message starts one;
 * `new Date(null)` would otherwise read as a cycle that reset in 1970.
 */
export function readCycle(
	field: CycleField,
	snapshots: UsageSnapshot[],
	utilization: number,
	resetsAt: string | null | undefined,
	now: number,
): CycleReading | null {
	if (!resetsAt) return null;
	const resetAt = new Date(resetsAt).getTime();
	if (!Number.isFinite(resetAt) || resetAt <= 0) return null;
	const duration = CYCLE_MS[field];
	const cycleStart = resetAt - duration;
	const nowRatio = Math.min(Math.max((now - cycleStart) / duration, 0), 1);
	const current = filterToCurrentCycle(snapshots, field, cycleStart, now);

	const averagePace = nowRatio >= MIN_ELAPSED ? utilization / (nowRatio * 100) : null;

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
	// Rounded as the headline shows it: 99.6% is drawn as 100 and must read as
	// the limit, not as "100% at reset".
	if (Math.round(utilization) >= 100 || nowRatio < MIN_ELAPSED) return null;
	const perCycle = Math.max(utilization, 0) / nowRatio;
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
 * dropping an edge label that now would collide with. 7d: each local
 * midnight inside the cycle, labelled with the day it begins, so a time in
 * the headline and the rule drawn for it fall on the same day; now is the
 * vertical rule, not a label, because the weekdays already fill the row.
 */
export function axisTicks(
	field: CycleField,
	reading: Pick<CycleReading, "cycleStart" | "resetAt" | "nowRatio">,
	locale: string,
	/** A label's width with the space after it, as a share of the plot. */
	labelWidth: number,
): AxisTick[] {
	const { cycleStart, resetAt, nowRatio } = reading;
	if (field === "sevenDay") {
		const ticks: AxisTick[] = [];
		const day = new Date(cycleStart);
		day.setHours(0, 0, 0, 0);
		// setDate rather than adding 24h, so a daylight-saving change does not
		// move the midnights off midnight.
		// A cycle that starts at midnight labels its first day too.
		if (day.getTime() < cycleStart) day.setDate(day.getDate() + 1);
		for (; day.getTime() < resetAt; day.setDate(day.getDate() + 1)) {
			const ratio = (day.getTime() - cycleStart) / (resetAt - cycleStart);
			ticks.push({
				ratio,
				label: formatWeekday(day.getTime(), locale),
				anchor: ratio < labelWidth / 2 ? "start" : 1 - ratio < labelWidth / 2 ? "end" : "middle",
			});
		}
		return ticks;
	}
	// An edge's label runs inwards from it and now's is centred on it, so they
	// clear each other only a label and a half apart.
	const clear = labelWidth * 1.5;
	const now = cycleStart + nowRatio * CYCLE_MS[field];
	const ticks: AxisTick[] = [];
	if (nowRatio >= clear) {
		ticks.push({ ratio: 0, label: formatClock(cycleStart, locale), anchor: "start" });
	}
	ticks.push({
		ratio: nowRatio,
		label: formatClock(now, locale),
		now: true,
		anchor: nowRatio < labelWidth / 2 ? "start" : 1 - nowRatio < labelWidth / 2 ? "end" : "middle",
	});
	if (1 - nowRatio >= clear) {
		ticks.push({ ratio: 1, label: formatClock(resetAt, locale), anchor: "end" });
	}
	return ticks;
}
