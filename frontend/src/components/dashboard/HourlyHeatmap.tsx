import { useTranslation } from "react-i18next";
import { Card } from "./Card";

interface HourlyHeatmapProps {
	data: Record<number, number>;
	className?: string;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Hours that get a number under them. Every third would crowd the panel. */
const AXIS_HOURS = new Set([0, 6, 12, 18]);

/**
 * When the work happens, by the hour of the day, over everything Claude Code
 * has counted: its stats file keeps hours as one all-time tally, not per day.
 * The current hour is lit, so the row reads against now.
 */
export function HourlyHeatmap({ data, className = "" }: HourlyHeatmapProps) {
	const { t } = useTranslation();

	const counts = HOURS.map((hour) => data[hour] || 0);
	const max = Math.max(...counts, 1);
	const total = counts.reduce((sum, value) => sum + value, 0);
	const peakHour = total > 0 ? counts.indexOf(max) : null;
	const nowHour = new Date().getHours();

	return (
		<Card
			title={t("dashboard.hourlyActivity")}
			className={className}
			aside={
				peakHour !== null ? (
					<span className="shrink-0 text-caption text-cv-text-muted">
						{t("dashboard.hourlyPeak")}{" "}
						<span className="instrument text-body text-cv-text">
							{t("dashboard.hourLabel", { hour: peakHour })}
						</span>
					</span>
				) : undefined
			}
		>
			<div className="flex h-[52px] items-end gap-[3px]" aria-hidden="true">
				{HOURS.map((hour) => (
					<span
						key={hour}
						className={`flex-1 rounded-t-[1px] bg-key ${hour === nowHour ? "glow-key" : ""}`}
						style={{
							// The square root, so the hours that are not the nightly
							// batch still differ from each other.
							height: `${counts[hour] > 0 ? Math.max(Math.sqrt(counts[hour] / max) * 100, 4) : 2}%`,
							opacity: hour === nowHour ? 1 : counts[hour] > 0 ? 0.6 : 0.22,
						}}
						title={`${t("dashboard.hourLabel", { hour })} · ${counts[hour]}`}
					/>
				))}
			</div>
			<div className="instrument mt-1 flex gap-[3px] text-caption text-cv-text-muted">
				{HOURS.map((hour) => (
					<span
						key={hour}
						className={`flex-1 whitespace-nowrap text-center ${hour === nowHour ? "text-cv-text" : ""}`}
					>
						{hour === nowHour
							? t("dashboard.chartNow")
							: AXIS_HOURS.has(hour) && Math.abs(hour - nowHour) > 2
								? String(hour).padStart(2, "0")
								: ""}
					</span>
				))}
			</div>
		</Card>
	);
}
