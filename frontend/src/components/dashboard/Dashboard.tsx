import { Server } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Segmented } from "../ui/Segmented";
import { useTranslation } from "react-i18next";
import { type AgentProvider, agentDisplayName } from "../../../../shared/types";
import { useDashboard } from "../../hooks/useDashboard";
import { usePeers } from "../../hooks/usePeers";
import { DailyUsageChart } from "./DailyUsageChart";
import { SttUsageCard } from "./SttUsageCard";
import { GlassesBatteryCard } from "./GlassesBatteryCard";
import { HourlyHeatmap } from "./HourlyHeatmap";
import { AgentUsageCard } from "./AgentUsageCard";
import { fitTabs } from "./fit-tabs";
import { ModelUsageChart } from "./ModelUsageChart";
import { PeerServerCard } from "./PeerServerCard";
import { UsageLimits } from "./UsageLimits";

interface DashboardProps {
	className?: string;
	compact?: boolean; // true when in narrow side panel
	/** The agent in use. It leads the picker until the reader changes it. */
	defaultAgent?: AgentProvider;
}

type AgentTab = "claude" | "codex" | "grok" | "opencode" | "pi" | "hermes" | "sakana" | "antigravity";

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
const MORE = "more";
const LESS = "less";

/**
 * How wide each agent's tab draws, from its label: the segment's text size and
 * padding, at the weight a selected one takes so a selection never overflows.
 */
function measureTabs(labels: string[]): { widths: number[]; more: number } {
	const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
	const minimum = Math.max(44, (44 / 14) * root);
	const ctx = document.createElement("canvas").getContext("2d");
	if (!ctx) return { widths: labels.map(() => minimum * 2), more: minimum };
	ctx.font = `600 ${(13 / 14) * root}px ${getComputedStyle(document.body).fontFamily}`;
	const pad = 1.5 * root + 2;
	return {
		widths: labels.map((label) => Math.max(minimum, ctx.measureText(label).width + pad)),
		more: minimum,
	};
}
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
	const [allTabs, setAllTabs] = useState(false);
	const [tabsWidth, setTabsWidth] = useState(0);
	// A callback ref, because the row comes and goes with the second agent.
	const tabsObserver = useRef<ResizeObserver | null>(null);
	const tabsRef = useCallback((el: HTMLDivElement | null) => {
		tabsObserver.current?.disconnect();
		tabsObserver.current = null;
		if (!el) return;
		const observer = new ResizeObserver(([entry]) => setTabsWidth(entry.contentRect.width));
		observer.observe(el);
		tabsObserver.current = observer;
	}, []);
	const codexLimits = data?.codexUsageLimits;
	const grokUsage = data?.grokUsage;
	const opencodeUsage = data?.opencodeUsage;
	const piUsage = data?.piUsage;
	const hermesUsage = data?.hermesUsage;
	const sakanaUsage = data?.sakanaUsage;
	const antigravityUsage = data?.antigravityUsage;
	const sttUsage = data?.sttUsage;
	const glassesBattery = data?.glassesBattery;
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
		...(opencodeUsage ? (["opencode"] as const) : []),
		...(piUsage ? (["pi"] as const) : []),
		...(hermesUsage ? (["hermes"] as const) : []),
		...(sakanaUsage ? (["sakana"] as const) : []),
		...(antigravityUsage ? (["antigravity"] as const) : []),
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
	// Tabs that do not fit fold into "+N"; the chosen agent stays in view.
	// Unfolded, the row keeps a way back, or it stays two rows for good.
	let shownTabs = availableTabs;
	let folds = false;
	if (tabsWidth > 0) {
		const { widths, more } = measureTabs(availableTabs.map(agentDisplayName));
		const fit = fitTabs(widths, availableTabs.indexOf(effectiveTab), tabsWidth, more, 6);
		folds = fit.folded > 0;
		if (!allTabs) shownTabs = fit.shown.map((i) => availableTabs[i]);
	}
	const foldedCount = availableTabs.length - shownTabs.length;
	const tabOptions = [
		...shownTabs.map((id) => ({ value: id as string, label: agentDisplayName(id) })),
		...(foldedCount > 0 ? [{ value: MORE, label: `+${foldedCount}` }] : []),
		...(allTabs && folds ? [{ value: LESS, label: t("dashboard.fewerAgents") }] : []),
	];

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
				<div className="text-caption text-danger">
					{t("common.error")}: {error}
				</div>
			</div>
		);
	}

	return (
		<div
			className={`overflow-y-auto overscroll-contain px-4 py-4 ${className}`}
		>
			<section aria-label={t("dashboard.agentUsage")}>
				{showAgentTabs && (
					<div ref={tabsRef} className="mb-3">
					<Segmented
						label={t("dashboard.agentUsage")}
						value={effectiveTab as string}
						options={tabOptions}
						onChange={(value) => {
							if (value === MORE) setAllTabs(true);
							else if (value === LESS) setAllTabs(false);
							else setAgentTab(value as AgentTab);
						}}
						className="max-w-full flex-wrap"
					/>
					</div>
				)}

				{effectiveTab === "grok" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.grokUsage")}
							footnote={t("dashboard.grokNoRateLimitInfo")}
							usage={grokUsage}
							aside={
								grokUsage?.planType && (
									<span className="shrink-0 text-caption text-cv-text-muted">
										{grokUsage.planType}
									</span>
								)
							}
						/>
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
				) : effectiveTab === "sakana" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.sakanaUsage")}
							footnote={t("dashboard.sakanaNoRateLimitInfo")}
							usage={sakanaUsage}
						/>
					</div>
				) : effectiveTab === "antigravity" ? (
					<div className={gridClass(compact)}>
						<AgentUsageCard
							title={t("dashboard.antigravityUsage")}
							footnote={t("dashboard.antigravityNoRateLimitInfo")}
							usage={antigravityUsage}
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
					{/* Absent until the glasses app has connected here from a device. */}
					{glassesBattery && <GlassesBatteryCard battery={glassesBattery} />}
					{sortedPeers.map((peer) => (
						<PeerServerCard key={peer.id} peer={peer} />
					))}
				</div>
			</section>
		</div>
	);
}
