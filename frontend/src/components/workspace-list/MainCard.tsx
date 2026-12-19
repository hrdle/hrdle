/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BoardGroup } from "../../../../shared/board-groups";
import type { ExtendedSessionResponse } from "../../../../shared/types";
import { LONG_PRESS_STYLE, useLongPress } from "../../hooks/useLongPress";
import { formatRelativeTime } from "../../utils/format";
import { sessionTitle } from "../../utils/main-session";
import { cardLead, countGroups, nearlyFullContext } from "../../utils/session-card";
import { Lamp } from "../Lamp";
import { ContextPercent, StateCounts, StateLabel } from "./PaneRows";

/**
 * More lamps than this and the rest are a number: the icon's own eleven.
 */
const MAX_LAMPS = 11;

/**
 * The main is someone to talk to, and the one card that sees every other
 * workspace: its own state, a lamp for each of the others with their counts
 * in words, and what it last said. It wears the color the long-press menu
 * sets on every workspace, as a surface rather than a stripe.
 */
export function MainCard({
	session,
	accentColor,
	others = [],
	still = false,
	band = false,
	onSelect,
	onShowMenu,
}: {
	session: ExtendedSessionResponse;
	accentColor?: string;
	/** The other workspaces' states, the soonest-needed first. */
	others?: BoardGroup[];
	still?: boolean;
	/** The main is the session open behind the list. */
	band?: boolean;
	onSelect: (session: ExtendedSessionResponse) => void;
	onShowMenu: (session: ExtendedSessionResponse) => void;
}) {
	const { t, i18n } = useTranslation();
	const { consumeLongPress, handlers } = useLongPress(() => onShowMenu(session));
	const { panes, state } = cardLead(session);
	const reply = session.mainReply;
	const context = nearlyFullContext(panes);
	const shown = others.slice(0, MAX_LAMPS);
	const counts = countGroups(others);

	return (
		<div
			onClick={(e) => {
				if (!consumeLongPress(e)) onSelect(session);
			}}
			{...handlers}
			style={LONG_PRESS_STYLE}
			className="px-2 py-1.5 cursor-pointer select-none"
		>
			<div
				aria-current={band || undefined}
				className="rounded-card border px-3.5 py-3 flex flex-col gap-2 transition-[filter] active:brightness-95"
				style={{
					backgroundColor: accentColor
						? `color-mix(in srgb, ${accentColor} 12%, var(--color-surface))`
						: "var(--color-surface)",
					borderColor: accentColor
						? `color-mix(in srgb, ${accentColor} 30%, var(--color-border))`
						: "var(--color-border)",
				}}
			>
				<div className="flex items-center gap-2.5 min-w-0">
					<span className="text-[17px] font-bold text-th-text shrink-0">{sessionTitle(session, t)}</span>
					<StateLabel state={state} band={band} still={still} className="min-w-0" />
					{reply?.at && (
						<span className="text-[13px] text-th-text-muted whitespace-nowrap">
							{formatRelativeTime(reply.at, t, i18n.language)}
						</span>
					)}
					{context !== undefined && (
						<span className="text-[13px] text-th-text-muted">
							<ContextPercent percent={context} />
						</span>
					)}
					<ChevronRight className="w-4 h-4 text-th-text-muted shrink-0 ml-auto" aria-hidden="true" />
				</div>
				{others.length > 0 && (
					<div className="flex items-center gap-x-3 gap-y-1 flex-wrap min-w-0 text-[13px] text-th-text-soft">
						{/* The counts beside it say the same in words. */}
						<span aria-hidden="true" className="flex items-center gap-[3px]">
							{shown.map((group, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: lamps of one state are interchangeable; the index is their place in the row
								<Lamp key={i} variant="single" size="sm" state={group} still={still} />
							))}
							{others.length > shown.length && (
								<span className="ml-1 text-th-text-muted tabular-nums">+{others.length - shown.length}</span>
							)}
						</span>
						<StateCounts counts={counts} />
					</div>
				)}
				{reply && <p className="text-[14px] leading-normal text-th-text line-clamp-2">{reply.text}</p>}
			</div>
		</div>
	);
}
