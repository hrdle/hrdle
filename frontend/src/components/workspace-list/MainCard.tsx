/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { ChevronRight, MessageSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
	AGENT_PROVIDERS,
	type ExtendedSessionResponse,
	isAgentProvider,
} from "../../../../shared/types";
import { LONG_PRESS_STYLE, useLongPress } from "../../hooks/useLongPress";
import { formatModelName, formatRelativeTime } from "../../utils/format";
import { sessionTitle, workspaceIndicator } from "../../utils/main-session";
import { ContextMeter, MemoryLabel } from "./PaneRows";

/**
 * The main is someone to talk to: its card leads with what it last said and
 * what the other workspaces need, and wears the color the long-press menu sets
 * on every workspace, as a surface rather than a stripe.
 */
export function MainCard({
	session,
	accentColor,
	mainTally,
	onSelect,
	onShowMenu,
}: {
	session: ExtendedSessionResponse;
	accentColor?: string;
	/** The other workspaces' standing. */
	mainTally?: { waiting: number; working: number };
	onSelect: (session: ExtendedSessionResponse) => void;
	onShowMenu: (session: ExtendedSessionResponse) => void;
}) {
	const { t, i18n } = useTranslation();
	const { consumeLongPress, handlers } = useLongPress(() => onShowMenu(session));
	const agent = session.agent ?? session.currentCommand;
	const agentLabel =
		agent && isAgentProvider(agent)
			? t(AGENT_PROVIDERS[agent].labelKey)
			: session.blocks?.[0]?.program;
	const isMultiWorkspace =
		(session.blocks?.length ?? 0) > 1 || (session.windows?.length ?? 0) > 1;
	const cardIndicator = workspaceIndicator(session);
	const isWaiting = cardIndicator === "waiting_input";
	const hasWaitingTool =
		!!session.waitingToolName && session.waitingToolName !== "UserInput";
	// A program that is not an agent says that it waits and not on what, so
	// there is no tool to name.
	const programWaits = !!session.blocks?.some(
		(p) => p.program && p.indicatorState === "waiting_input",
	);
	const waitingLabel = programWaits && !hasWaitingTool
		? t("session.waitingInput")
		: session.waitingToolName === "AskUserQuestion"
			? t("session.waitingQuestion")
			: session.waitingToolName === "EnterPlanMode"
				? t("session.waitingPlan")
				: session.waitingToolName === "ExitPlanMode"
					? t("session.waitingPlan")
					: session.waitingToolName === "UserInput"
						? t("session.waitingInput")
						: t("session.waitingPermission");
	const metaRow = !isMultiWorkspace && (agentLabel || session.metrics) && (
		<div className="flex items-center gap-3 flex-wrap text-[11px] text-th-text-muted">
			{agentLabel && (
				<span className="inline-flex items-center shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full font-medium bg-th-text-muted/15 text-th-text-secondary">
					{agentLabel}
					{session.metrics?.model && (
						<span className="ml-1.5 text-th-text-muted" title={session.metrics.model}>
							{formatModelName(session.metrics.model)}
						</span>
					)}
				</span>
			)}
			{session.metrics && <ContextMeter metrics={session.metrics} />}
			<MemoryLabel bytes={session.metrics?.memoryRssBytes} />
		</div>
	);

	const stateLabel = isWaiting
		? waitingLabel
		: cardIndicator === "processing"
			? t("session.processing")
			: t("main.idle");
	const reply = session.mainReply;
	return (
		<div
			onClick={(e) => {
				if (!consumeLongPress(e)) onSelect(session);
			}}
			{...handlers}
			style={LONG_PRESS_STYLE}
			className="px-2 py-1.5 cursor-pointer select-none"
		>
			<span className="sr-only">{sessionTitle(session, t)}</span>
			<div
				className="rounded-xl border px-3 py-2.5 flex flex-col gap-1.5 transition-[filter] active:brightness-95"
				style={{
					backgroundColor: accentColor
						? `color-mix(in srgb, ${accentColor} 12%, var(--color-surface))`
						: "var(--color-surface)",
					borderColor: accentColor
						? `color-mix(in srgb, ${accentColor} 30%, var(--color-border))`
						: "var(--color-border)",
				}}
			>
				<div className="flex items-center gap-2 min-w-0">
					<span
						className="w-6 h-6 rounded-full flex items-center justify-center shrink-0"
						style={{
							backgroundColor: accentColor ?? "var(--color-text-secondary)",
							color: accentColor ? "#fff" : "var(--color-bg)",
						}}
					>
						<MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
					</span>
					<span className="text-[12px] text-th-text-muted truncate min-w-0">
						{stateLabel}
						{reply?.at && ` · ${formatRelativeTime(reply.at, t, i18n.language)}`}
					</span>
					{mainTally && mainTally.waiting > 0 && (
						<span className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-400 light:text-amber-700">
							<span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
							{t("main.tallyWaiting", { count: mainTally.waiting })}
						</span>
					)}
					{mainTally && mainTally.working > 0 && (
						<span className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-full text-[11px] bg-blue-500/15 text-blue-400 light:text-blue-700">
							<span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
							{t("main.tallyWorking", { count: mainTally.working })}
						</span>
					)}
					<ChevronRight className="w-4 h-4 text-th-text-muted shrink-0 ml-auto" aria-hidden="true" />
				</div>
				{reply && (
					<p className="text-[13px] leading-snug text-th-text line-clamp-2">{reply.text}</p>
				)}
				{metaRow}
			</div>
		</div>
	);
}
