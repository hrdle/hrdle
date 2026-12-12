import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { GlassesBatteryStatus } from "../../../../shared/types";
import { formatRelativeTime } from "../../utils/format";
import { Card } from "./Card";

interface GlassesBatteryCardProps {
	battery: GlassesBatteryStatus;
	className?: string;
}

const LOW = 20;

function BatteryIcon({ level, charging }: { level: number; charging?: boolean }) {
	const cls = "w-5 h-5 shrink-0";
	if (charging) return <BatteryCharging className={`${cls} text-emerald-500`} aria-hidden />;
	if (level <= LOW) return <BatteryLow className={`${cls} text-red-500`} aria-hidden />;
	if (level < 70) return <BatteryMedium className={`${cls} text-th-text-secondary`} aria-hidden />;
	return <BatteryFull className={`${cls} text-th-text-secondary`} aria-hidden />;
}

/**
 * The G2 glasses' battery, as the glasses app last reported it.
 *
 * "Unknown" is its own state, never 0%: the level exists only while the app is
 * connected and the glasses are linked to the phone, and an empty bar would
 * read as glasses about to die when they may be full and in a drawer.
 */
export function GlassesBatteryCard({ battery, className = "" }: GlassesBatteryCardProps) {
	const { t, i18n } = useTranslation();
	const { level, charging, lastKnown } = battery;
	const known = level !== undefined;

	return (
		<Card title={t("dashboard.glassesBattery")} className={className}>
			{known ? (
				<div className="flex items-center gap-2.5">
					<BatteryIcon level={level} charging={charging} />
					<span
						className={`text-2xl font-semibold tabular-nums ${level <= LOW && !charging ? "text-red-500" : "text-th-text"}`}
					>
						{level}%
					</span>
					{charging && (
						<span className="text-[11px] text-emerald-500">
							{t("dashboard.glassesBatteryCharging")}
						</span>
					)}
				</div>
			) : (
				<div>
					<span className="text-2xl font-semibold text-th-text-muted">
						{t("dashboard.glassesBatteryUnknown")}
					</span>
					<p className="mt-1 text-[11px] text-th-text-muted">
						{lastKnown
							? t("dashboard.glassesBatteryLastKnown", {
									level: lastKnown.level,
									when: formatRelativeTime(lastKnown.at, t, i18n.language),
								})
							: t("dashboard.glassesBatteryNoReading")}
					</p>
				</div>
			)}
			{known && (
				<div
					className="mt-2.5 h-1.5 rounded-full bg-th-tint/[0.08] overflow-hidden"
					role="meter"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={level}
					aria-label={t("dashboard.glassesBattery")}
				>
					<div
						className={`h-full rounded-full ${charging ? "bg-emerald-500" : level <= LOW ? "bg-red-500" : "bg-th-text-secondary"}`}
						style={{ width: `${level}%` }}
					/>
				</div>
			)}
		</Card>
	);
}
