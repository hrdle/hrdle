import { useTranslation } from "react-i18next";
import type { DailyActivity } from "../../../../shared/types";
import { Card } from "./Card";

interface DailyUsageChartProps {
	data: DailyActivity[];
}

/** "2026-12-18" as local midnight; `new Date()` would read it as UTC. */
function localDay(date: string): Date {
	const [y, m, d] = date.split("-").map(Number);
	return new Date(y, (m ?? 1) - 1, d ?? 1);
}

function isSameDay(a: Date, b: Date): boolean {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

function dateKey(day: Date): string {
	const m = String(day.getMonth() + 1).padStart(2, "0");
	const d = String(day.getDate()).padStart(2, "0");
	return `${day.getFullYear()}-${m}-${d}`;
}

/**
 * The seven days ending at `last`, a day with no record as 0: the stats file
 * leaves out days nothing happened, and seven bars of whatever days it kept
 * would read as a week that was not one.
 */
export function lastSevenDays(data: DailyActivity[], last: Date): DailyActivity[] {
	const byDate = new Map(data.map((d) => [d.date, d]));
	return Array.from({ length: 7 }, (_, i) => {
		const day = new Date(last.getFullYear(), last.getMonth(), last.getDate() - 6 + i);
		const key = dateKey(day);
		return (
			byDate.get(key) ?? { date: key, messageCount: 0, sessionCount: 0, tokensIn: 0, tokensOut: 0 }
		);
	});
}

/**
 * The latest day's figures over the week's messages. Claude Code writes its
 * stats file when it gets to it, so the latest day is not always today, and
 * the heading says which day it is rather than calling yesterday "Today".
 */
export function DailyUsageChart({ data }: DailyUsageChartProps) {
	const { t, i18n } = useTranslation();
	const locale = i18n.language;

	if (data.length === 0) {
		return (
			<Card title={t("dashboard.today")}>
				<div className="text-caption text-cv-text-muted">{t("dashboard.noActivityData")}</div>
			</Card>
		);
	}

	const latest = data[data.length - 1];
	const latestDay = localDay(latest.date);
	const week = lastSevenDays(data, latestDay);
	const isToday = isSameDay(latestDay, new Date());
	const max = Math.max(...week.map((d) => d.messageCount), 1);

	return (
		<Card
			title={
				<div className="flex min-w-0 items-baseline gap-2">
					<h3 className="truncate text-title font-semibold text-cv-text">
						{isToday
							? t("dashboard.today")
							: latestDay.toLocaleDateString(locale, { month: "short", day: "numeric" })}
					</h3>
					<span className="text-caption text-cv-text-muted">{t("dashboard.messagesPerDay")}</span>
				</div>
			}
			aside={
				<span className="instrument shrink-0 text-body text-cv-text">
					{latest.messageCount.toLocaleString(locale)}
				</span>
			}
		>
			<div className="flex h-[52px] items-end gap-[3px]" aria-hidden="true">
				{week.map((day, i) => (
					// Older is darker, as on the usage line.
					<span
						key={day.date}
						className="flex-1 rounded-t-[1px] bg-key"
						style={{
							height: `${Math.max((day.messageCount / max) * 100, day.messageCount > 0 ? 4 : 0)}%`,
							opacity: week.length > 1 ? 0.22 + (0.63 * i) / (week.length - 1) : 0.85,
						}}
						title={`${day.date}: ${day.messageCount}`}
					/>
				))}
			</div>
			<div className="instrument mt-1 flex gap-[3px] text-caption text-cv-text-muted">
				{week.map((day, i) => (
					<span key={day.date} className="flex-1 text-center">
						{i === week.length - 1 && isToday
							? t("dashboard.chartToday")
							: localDay(day.date).toLocaleDateString(locale, { weekday: "narrow" })}
					</span>
				))}
			</div>
			{/* Tokens are not here: Claude Code's stats file does not keep them per day. */}
			<div className="mt-2 text-body text-cv-text-secondary">
				<span className="instrument text-cv-text">{latest.sessionCount}</span>{" "}
				{t("dashboard.sessionsUnit", { count: latest.sessionCount })}
			</div>
		</Card>
	);
}
