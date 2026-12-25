import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { BOARD_GROUPS, groupSessionsForBoard } from "../../../shared/board-groups";
import {
	AGENT_PROVIDERS,
	type BlockInfo,
	type ExtendedSessionResponse,
	isAgentProvider,
	LOCAL_PEER_ID,
} from "../../../shared/types";
import { formatRelativeTime } from "../utils/format";
import { sessionTitle } from "../utils/main-session";
import { workFolder } from "../utils/path";
import { cardLead, paneCounts, stateNameKey } from "../utils/session-card";
import { Lamp } from "./Lamp";
import { ReasonChip, StateCounts, WorkFolder } from "./workspace-list/PaneRows";

interface WorkspaceBoardProps {
	sessions: ExtendedSessionResponse[];
	/** The session open behind the list. */
	selectedKey?: string | null;
	/** Whether a session's server has stopped answering. */
	isStill?: (session: ExtendedSessionResponse) => boolean;
	/** Open a pane of the session, switching to its window first. */
	onOpenPane: (session: ExtendedSessionResponse, pane: BlockInfo | undefined) => void;
}

const keyOf = (s: ExtendedSessionResponse) => `${s.peerId ?? LOCAL_PEER_ID}:${s.id}`;

/**
 * The workspace list regrouped by what each agent needs from a person, one
 * row per workspace. It is a way to find a session, not to manage one:
 * renaming, reordering and pane operations stay on the list. A row says what
 * the list's card says - the question, else the latest words - of the same
 * pane, and opens that pane.
 */
export function WorkspaceBoard({ sessions, selectedKey, isStill, onOpenPane }: WorkspaceBoardProps) {
	const { t, i18n } = useTranslation();
	const containerRef = useRef<HTMLDivElement>(null);
	// A session remembered from before a restart has no agent to report on;
	// it would only inflate "idle". The list is where it is resumed from.
	const sections = groupSessionsForBoard(sessions.filter((s) => s.state !== "lost"));

	const moveFocus = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		const rows = Array.from(
			containerRef.current?.querySelectorAll<HTMLButtonElement>("[data-board-row]") ?? [],
		);
		if (rows.length === 0) return;
		e.preventDefault();
		const at = rows.indexOf(document.activeElement as HTMLButtonElement);
		const step = e.key === "ArrowDown" ? 1 : -1;
		const next = at < 0 ? 0 : (at + step + rows.length) % rows.length;
		rows[next]?.focus();
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the row buttons inside
		<div ref={containerRef} onKeyDown={moveFocus}>
			{BOARD_GROUPS.map((group) => {
				const rows = sections[group];
				if (rows.length === 0) return null;
				return (
					<section key={group} className="mb-3">
						<h3 className="px-2 pt-3 pb-0.5 text-[13px] font-bold text-th-text">
							{t(stateNameKey(group))}{" "}
							<span className="font-medium text-th-text-muted tabular-nums">{rows.length}</span>
						</h3>
						{rows.map((session) => {
							const { panes, pane, state, statement } = cardLead(session);
							const since = pane?.statusSince || statement?.at;
							const background = pane?.background;
							const agent = pane?.agent ?? session.agent;
							const agentLabel =
								agent && isAgentProvider(agent) ? t(AGENT_PROVIDERS[agent].labelKey) : pane?.program;
							const remote =
								session.peerId && session.peerId !== LOCAL_PEER_ID ? session.peerNickname : undefined;
							const where = [agentLabel, remote].filter(Boolean).join(" · ");
							const selected = !!selectedKey && keyOf(session) === selectedKey;
							const title = sessionTitle(session, t);
							const asking = group === "needsYou";
							return (
								<button
									key={keyOf(session)}
									type="button"
									data-board-row
									aria-current={selected || undefined}
									onClick={() => onOpenPane(session, pane)}
									className="w-full text-left block px-2 py-2 rounded-control hover:bg-th-tint/[0.04] active:bg-th-tint/[0.06] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
								>
									<span className="flex items-center gap-2.5 min-h-[22px]">
										{/* The section's heading names the state; the lamp is its picture. */}
										<Lamp
											variant={selected ? "band" : "single"}
											size="sm"
											state={group}
											still={isStill?.(session)}
											label={t(stateNameKey(group))}
										/>
										<span className="text-[15px] font-semibold text-th-text truncate min-w-0">
											{title}
										</span>
										{where && (
											<span className="text-[12px] text-th-text-muted truncate min-w-0 max-sm:hidden">
												{where}
											</span>
										)}
										<span className="ml-auto shrink-0 text-[12px] text-th-text-muted tabular-nums whitespace-nowrap">
											{since ? formatRelativeTime(since, t, i18n.language) : ""}
										</span>
									</span>
									{!statement && state.reason && (
										<span className="mt-0.5 block">
											<ReasonChip reason={state.reason} />
										</span>
									)}
									{(statement || background) && (
										<span className="mt-0.5 flex items-start gap-2 min-w-0">
											{statement && (
												<span
													className={`min-w-0 text-[13.5px] leading-snug [overflow-wrap:anywhere] ${
														asking ? "line-clamp-2 text-th-text-soft" : "line-clamp-1 text-th-text-muted"
													}`}
												>
													{/* The reason leads the question, so the title keeps the top line. */}
													{state.reason && <ReasonChip reason={state.reason} className="mr-1.5 align-[1px]" />}
													{statement.text}
												</span>
											)}
											{background && (
												<span className="shrink-0 px-1.5 rounded-chip border border-th-border text-caption leading-[18px] text-th-text-secondary whitespace-nowrap">
													{t("board.background", { what: background.join(", ") })}
												</span>
											)}
										</span>
									)}
									<span className="mt-0.5 flex items-center gap-x-3 text-[12px] text-th-text-muted">
										{/* The one lamp is the lead's; every pane is counted here. */}
										<StateCounts counts={paneCounts(panes, pane)} />
										{!session.main && (
											<WorkFolder folder={workFolder(session.currentPath, title)} />
										)}
									</span>
								</button>
							);
						})}
					</section>
				);
			})}
		</div>
	);
}
