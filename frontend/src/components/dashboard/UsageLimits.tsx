import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
	UsageCycleInfo,
	UsageLimitsStatus,
	UsageScopedLimit,
	UsageSnapshot,
} from "../../../../shared/types";
import { Card, CardTitle } from "./Card";
import { type UsageChartOverlay, UsageChart, UsageChartLegend } from "./UsageChart";

interface UsageLimitsData {
	fiveHour?: UsageCycleInfo;
	sevenDay?: UsageCycleInfo;
	scopedLimits?: UsageScopedLimit[];
}

/**
 * Per-model lines are told apart by their dash, not by a hue: the usage line
 * is the chart's one colour, and a model's limit is a quantity, not a state.
 * None is solid, since the usage line is and its faded start is as grey as
 * these; dash-dot first, because the projection is a plain dash and the even
 * pace a dot.
 */
const OVERLAY_DASHES = ["6 2 1 2", "2 2", "8 2 2 2 2 2", "1 2", "4 2"];

function toOverlays(
	scopedLimits: UsageScopedLimit[] | undefined,
	group: "session" | "weekly",
): UsageChartOverlay[] {
	if (!scopedLimits?.length) return [];
	// Dashed by the model's name, so a model scoped in both cycles is drawn
	// the same way in both charts.
	const names = [...new Set(scopedLimits.map((limit) => limit.name))];
	return scopedLimits.flatMap((limit) =>
		limit.group === group
			? [
					{
						key: limit.key,
						name: limit.name,
						utilization: limit.utilization,
						isActive: limit.isActive,
						dash: OVERLAY_DASHES[names.indexOf(limit.name) % OVERLAY_DASHES.length],
					},
				]
			: [],
	);
}

interface UsageLimitsProps {
	data: UsageLimitsData | null;
	status?: UsageLimitsStatus;
	history: UsageSnapshot[];
	title?: string;
	/** Render a placeholder for cycles that are absent from `data` (e.g. Codex free plan has no 5h). */
	showMissingCycles?: boolean;
	/** Small badge shown next to the title (e.g. plan name). */
	badge?: string;
	/** Optional banner shown above the cycles, e.g. "rate limit exceeded". */
	banner?: { message: string; tone?: "info" | "warning" | "danger" };
	/** Muted line under the cycles, for what this agent's data cannot show. */
	footnote?: ReactNode;
}

function formatTimeUntil(iso: string): string {
	const ms = new Date(iso).getTime() - Date.now();
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	if (minutes > 0) return `${minutes}m${seconds.toString().padStart(2, "0")}s`;
	return `${seconds}s`;
}

/** How long ago, coarse on purpose: the value is minutes old at best. */
export function formatAge(iso: string, now = Date.now()): string | null {
	const ms = now - new Date(iso).getTime();
	if (!Number.isFinite(ms) || ms < 60_000) return null;
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h${(minutes % 60).toString().padStart(2, "0")}m`;
}

function ErrorMessage({ status }: { status: UsageLimitsStatus }) {
	const { t } = useTranslation();
	if (!status.errorReason) return null;

	const messageKey: Record<
		NonNullable<UsageLimitsStatus["errorReason"]>,
		string
	> = {
		"rate-limited": "dashboard.usageErrorRateLimited",
		"no-credentials": "dashboard.usageErrorNoCredentials",
		unauthorized: "dashboard.usageErrorUnauthorized",
		"fetch-failed": "dashboard.usageErrorFetchFailed",
		unknown: "dashboard.usageErrorUnknown",
	};

	const message = t(messageKey[status.errorReason]);
	const isRateLimited = status.errorReason === "rate-limited";

	return (
		<div className="mb-2 text-caption text-cv-text-secondary">
			<div>{message}</div>
			{isRateLimited && (
				<div className="mt-0.5 text-cv-text-muted">
					{t("dashboard.usageErrorRateLimitedDetail")}
					{status.rateLimitedUntil && (
						<span>
							{" "}
							·{" "}
							{t("dashboard.usageRetryIn", {
								time: formatTimeUntil(status.rateLimitedUntil),
							})}
						</span>
					)}
				</div>
			)}
		</div>
	);
}

function StaleLabel({ lastSuccessAt }: { lastSuccessAt?: string }) {
	const { t } = useTranslation();
	const age = lastSuccessAt ? formatAge(lastSuccessAt) : null;
	return (
		<>
			{age
				? t("dashboard.usageStaleDataAge", { age })
				: t("dashboard.usageStaleData")}
		</>
	);
}

function MissingCyclePlaceholder({
	label,
	message,
}: {
	label: string;
	message: string;
}) {
	return (
		<div className="mt-3 flex items-center gap-2 first:mt-0">
			<span className="instrument w-5 text-caption text-cv-text-secondary">{label}</span>
			<span className="instrument text-[22px] font-medium leading-tight text-cv-text-muted">—</span>
			<span className="text-caption text-cv-text-muted">{message}</span>
		</div>
	);
}

function Banner({
	banner,
}: {
	banner: NonNullable<UsageLimitsProps["banner"]>;
}) {
	// Words carry the tone: a hue on a notice would be a fifth state colour.
	const toneClass =
		banner.tone === "danger"
			? "text-danger mono:font-semibold phosphor:font-semibold"
			: "text-cv-text-secondary";
	return (
		<div
			className={`mb-2 rounded-chip border border-cv-border px-2.5 py-1.5 text-caption ${toneClass}`}
		>
			{banner.message}
		</div>
	);
}

export function UsageLimits({
	data,
	status,
	history,
	title,
	showMissingCycles = false,
	badge,
	banner,
	footnote,
}: UsageLimitsProps) {
	const { t } = useTranslation();
	const heading = title ?? t("dashboard.usageLimits");
	const headingNode = (
		<div className="flex items-center gap-2 min-w-0">
			<CardTitle>{heading}</CardTitle>
			{badge && (
				<span className="shrink-0 text-caption text-cv-text-muted">
					{badge}
				</span>
			)}
		</div>
	);

	if (!data || (!data.fiveHour && !data.sevenDay)) {
		return (
			<Card title={headingNode} footnote={footnote}>
				{status?.errorReason ? (
					<ErrorMessage status={status} />
				) : (
					<div className="text-caption text-cv-text-muted">
						{t("dashboard.usageDataUnavailable")}
					</div>
				)}
			</Card>
		);
	}

	const missingMessage = t("dashboard.cycleNotInPlan");

	const sessionOverlays = toOverlays(data.scopedLimits, "session");
	const weeklyOverlays = toOverlays(data.scopedLimits, "weekly");

	const fiveHourNode = data.fiveHour ? (
		<UsageChart
			field="fiveHour"
			label={t("dashboard.fiveHourCycle")}
			snapshots={history}
			currentUtilization={data.fiveHour.utilization}
			resetsAt={data.fiveHour.resetsAt}
			overlays={sessionOverlays}
		/>
	) : showMissingCycles ? (
		<MissingCyclePlaceholder label={t("dashboard.fiveHourCycle")} message={missingMessage} />
	) : null;

	const sevenDayNode = data.sevenDay ? (
		<UsageChart
			field="sevenDay"
			label={t("dashboard.sevenDayCycle")}
			snapshots={history}
			currentUtilization={data.sevenDay.utilization}
			resetsAt={data.sevenDay.resetsAt}
			overlays={weeklyOverlays}
		/>
	) : showMissingCycles ? (
		<MissingCyclePlaceholder label={t("dashboard.sevenDayCycle")} message={missingMessage} />
	) : null;

	const legend = [
		...sessionOverlays.map((o) => ({ ...o, cycle: t("dashboard.fiveHourCycle") })),
		...weeklyOverlays.map((o) => ({ ...o, cycle: t("dashboard.sevenDayCycle") })),
	];

	return (
		<Card
			title={headingNode}
			aside={
				status?.isStale ? (
					<span className="shrink-0 text-caption text-cv-text-muted">
						<StaleLabel lastSuccessAt={status.lastSuccessAt} />
					</span>
				) : undefined
			}
			footnote={footnote}
		>
			{status?.errorReason && <ErrorMessage status={status} />}
			{banner && <Banner banner={banner} />}

			{fiveHourNode}
			{sevenDayNode}
			<UsageChartLegend overlays={legend} />
		</Card>
	);
}
