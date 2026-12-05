import { Bot, Server } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AgentProvider, agentDisplayName } from "../../../../shared/types";
import { useDashboard } from "../../hooks/useDashboard";
import { usePeers } from "../../hooks/usePeers";
import { formatTokens, formatUsd } from "../../utils/format";
import { Card, StatTile } from "./Card";
import { DailyUsageChart } from "./DailyUsageChart";
import { SttUsageCard } from "./SttUsageCard";
import { HourlyHeatmap } from "./HourlyHeatmap";
import { AgentUsageCard } from "./AgentUsageCard";
import { KimiDailyCostChart } from "./KimiDailyCostChart";
import { ModelUsageChart } from "./ModelUsageChart";
import { PeerServerCard } from "./PeerServerCard";
import { UsageLimits } from "./UsageLimits";

interface DashboardProps {
	className?: string;
	compact?: boolean; // true when in narrow side panel
	/** The agent in use. It leads the picker until the reader changes it. */
	defaultAgent?: AgentProvider;
}

type AgentTab = "claude" | "codex" | "grok" | "kimi" | "opencode" | "pi" | "hermes";

/**
 * One section header, so the sections read as sections.
 */
function SectionHeading({
	id,
	icon,
	children,
	aside,
}: {
	id: string;
	icon: ReactNode;
	children: ReactNode;
	aside?: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
			<div className="flex items-center gap-2">
				{icon}
				<h2 id={id} className="text-xs font-medium text-th-text-secondary">
					{children}
				</h2>
			</div>
			{aside}
		</div>
	);
}

const ICON_CLASS = "w-3.5 h-3.5 text-th-text-muted";
/** The two-column grid the wide layout uses; a compact panel just stacks. */
const gridClass = (compact: boolean) =>
	compact ? "space-y-3" : "md:grid md:grid-cols-2 md:gap-3 space-y-3 md:space-y-0";

export function Dashboard({ className = "", compact = false, defaultAgent }: DashboardProps) {
	const { t } = useTranslation();
	const { peers } = usePeers();
	const sortedPeers = useMemo(
		() => [...peers].sort((a, b) => a.order - b.order),
		[peers],
	);
	const { data, isLoading, error } = useDashboard(30000);
	// Nothing picked yet: the tabs open on the agent in use, so a Hermes-only
	// reader is not shown Claude's empty figures first.
	const [agentTab, setAgentTab] = useState<AgentTab | null>(null);
	const codexLimits = data?.codexUsageLimits;
	const grokUsage = data?.grokUsage;
	const kimiUsage = data?.kimiUsage;
	const opencodeUsage = data?.opencodeUsage;
	const piUsage = data?.piUsage;
	const hermesUsage = data?.hermesUsage;
	const openRouterUsage = data?.openRouterUsage;
	const sttUsage = data?.sttUsage;
	// Claude is "available" when we have any actionable Claude data. The endpoint
	// returns empty arrays / no-credentials errors on a Codex-only machine.
	const claudeAvailable =
		!!data &&
		(!!data.usageLimits ||
			(data.dailyActivity?.length ?? 0) > 0 ||
			(data.modelUsage?.length ?? 0) > 0);
	// Tabs render for every provider that has usage data. With one provider
	// (or none) the tab bar is hidden and that provider is forced.
	const availableTabs: AgentTab[] = [
		...(claudeAvailable ? (["claude"] as const) : []),
		...(codexLimits ? (["codex"] as const) : []),
		...(grokUsage ? (["grok"] as const) : []),
		// OpenRouter spend alone is enough: the key comes from the Kimi config, so
		// billed usage is worth showing even before any session lands in the window.
		...(kimiUsage || openRouterUsage ? (["kimi"] as const) : []),
		...(opencodeUsage ? (["opencode"] as const) : []),
		...(piUsage ? (["pi"] as const) : []),
		...(hermesUsage ? (["hermes"] as const) : []),
	];
	const showAgentTabs = availableTabs.length > 1;
	// A tab the reader chose wins; otherwise the agent in use; otherwise the
	// first provider that has anything to show.
	const preferred = availableTabs.find((id) => id === defaultAgent);
	const effectiveTab: AgentTab =
		(agentTab && availableTabs.includes(agentTab) ? agentTab : undefined) ??
		preferred ??
		availableTabs[0] ??
		"claude";

	if (isLoading && !data) {
		return (
			<div className={`p-2 ${className}`}>
				<div className="text-th-text-muted text-xs animate-pulse">
					{t("common.loading")}
				</div>
			</div>
		);
	}

	if (error && !data) {
		return (
			<div className={`p-2 ${className}`}>
				<div className="text-red-400 light:text-red-700 text-xs">
					{t("common.error")}: {error}
				</div>
			</div>
		);
	}

	return (
		<div
			className={`overflow-y-auto overscroll-contain px-4 py-4 ${className}`}
		>
			<section aria-labelledby="dashboard-agent-usage">
				<SectionHeading
					id="dashboard-agent-usage"
					icon={<Bot className={ICON_CLASS} />}
					aside={
						showAgentTabs && (
							<select
								value={effectiveTab}
								onChange={(e) => setAgentTab(e.target.value as AgentTab)}
								aria-label={t("dashboard.agentUsage")}
								className="bg-th-bg border border-th-border rounded px-2 py-1 text-xs text-th-text focus:outline-none focus:border-blue-500"
							>
								{availableTabs.map((id) => (
									<option key={id} value={id}>
										{agentDisplayName(id)}
									</option>
								))}
							</select>
						)
					}
				>
					{t("dashboard.agentUsage")}
				</SectionHeading>

				{effectiveTab === "grok" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.grokUsage")}
							footnote={t("dashboard.grokNoRateLimitInfo")}
							usage={grokUsage}
							aside={
								grokUsage?.planType && (
									<span className="px-1.5 py-px rounded border text-[10px] font-medium text-emerald-300 light:text-emerald-700 bg-emerald-400/10 border-emerald-400/20 shrink-0">
										{grokUsage.planType}
									</span>
								)
							}
						/>
					</div>
				) : effectiveTab === "kimi" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.kimiUsage")}
							footnote={t("dashboard.kimiNoRateLimitInfo")}
							usage={kimiUsage}
							costLabel={t("dashboard.usageCostEstimated")}
						/>
						{kimiUsage?.daily && (
							<div className="md:col-span-2">
								<KimiDailyCostChart daily={kimiUsage.daily} />
							</div>
						)}
						{openRouterUsage && (
							<Card
								className="md:col-span-2"
								title={t("dashboard.openRouterSpend")}
								aside={
									<span className="text-[10px] text-th-text-muted shrink-0">
										{t("dashboard.openRouterActual")}
									</span>
								}
								footnote={t("dashboard.openRouterWindowNote")}
							>
								<div className="grid grid-cols-3 gap-2.5">
									{(
										[
											["openRouterToday", openRouterUsage.usageDailyUsd],
											["openRouterThisWeek", openRouterUsage.usageWeeklyUsd],
											["openRouterThisMonth", openRouterUsage.usageMonthlyUsd],
										] as const
									).map(([labelKey, usd]) => (
										<StatTile key={labelKey} label={t(`dashboard.${labelKey}`)}>
											<div className="text-lg font-semibold text-th-text tabular-nums">
												{usd === undefined ? "—" : formatUsd(usd)}
											</div>
										</StatTile>
									))}
								</div>
								{openRouterUsage.creditsRemainingUsd !== undefined && (
									<div className="mt-3 flex justify-between text-xs text-th-text-secondary">
										<span>{t("dashboard.openRouterBalance")}</span>
										<span className="tabular-nums">
											<span
												className={
													openRouterUsage.creditsRemainingUsd <= 0
														? "text-red-400 light:text-red-700 font-semibold"
														: "text-th-text"
												}
											>
												{formatUsd(openRouterUsage.creditsRemainingUsd)}
											</span>
											{openRouterUsage.creditsPurchasedUsd !== undefined && (
												<span className="ml-1 text-th-text-muted">
													/ {formatUsd(openRouterUsage.creditsPurchasedUsd)}
												</span>
											)}
										</span>
									</div>
								)}
								{openRouterUsage.limitRemainingUsd != null && (
									<div className="mt-1 flex justify-between text-xs text-th-text-secondary">
										<span>{t("dashboard.openRouterKeyLimitRemaining")}</span>
										<span className="tabular-nums">
											{formatUsd(openRouterUsage.limitRemainingUsd)}
										</span>
									</div>
								)}
							</Card>
						)}
					</div>
				) : effectiveTab === "opencode" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.opencodeUsage")}
							footnote={t("dashboard.opencodeNoRateLimitInfo")}
							usage={opencodeUsage}
							costLabel={t("dashboard.usageCostRecorded")}
						/>
					</div>
				) : effectiveTab === "pi" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.piUsage")}
							footnote={t("dashboard.piNoRateLimitInfo")}
							usage={piUsage}
							costLabel={t("dashboard.usageCostRecorded")}
						/>
					</div>
				) : effectiveTab === "hermes" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.hermesUsage")}
							footnote={t("dashboard.hermesNoRateLimitInfo")}
							usage={hermesUsage}
							costLabel={t("dashboard.usageCostRecorded")}
						/>
					</div>
				) : effectiveTab === "codex" ? (
					<div className={gridClass(compact)}>
						<UsageLimits
							data={codexLimits || null}
							history={[]}
							title={t("dashboard.codexUsageLimits")}
							showMissingCycles
							badge={codexLimits?.planType}
							banner={
								codexLimits?.rateLimitExceeded
									? {
											message: t("dashboard.codexRateLimitExceeded"),
											tone: "danger",
										}
									: undefined
							}
							footnote={t("dashboard.codexOtherMetricsComingSoon")}
						/>
					</div>
				) : (
					<div className={gridClass(compact)}>
						<UsageLimits
							data={data?.usageLimits || null}
							status={data?.usageLimitsStatus}
							history={data?.usageHistory || []}
						/>
						<DailyUsageChart data={data?.dailyActivity || []} />
						<ModelUsageChart data={data?.modelUsage || []} />
						{data?.hourlyActivity &&
							Object.keys(data.hourlyActivity).length > 0 && (
								<HourlyHeatmap
									data={data.hourlyActivity}
									className="md:col-span-2"
								/>
							)}
					</div>
				)}
			</section>

			<section
				aria-labelledby="dashboard-server-status"
				className="mt-5 pt-4 border-t border-th-tint/[0.06]"
			>
				<SectionHeading
					id="dashboard-server-status"
					icon={<Server className={ICON_CLASS} />}
				>
					{t("dashboard.serverStatus")}
				</SectionHeading>
				<div className={gridClass(compact)}>
					{/* Latency is on the local server's own card now — see
					    NetworkLatencyInline. A card of its own spent 116px on two
					    numbers, above a list of peers it did not describe. */}
					{/* Not in the agent section above: Groq is not an agent, it is this
					    server's own outbound spend on the glasses' voice input. */}
					{sttUsage && <SttUsageCard usage={sttUsage} />}
					{sortedPeers.map((peer) => (
						<PeerServerCard key={peer.id} peer={peer} />
					))}
				</div>
			</section>
		</div>
	);
}
