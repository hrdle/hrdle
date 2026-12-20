import { useTranslation } from "react-i18next";
import type { BlockInfo } from "../../../../shared/types";
import { boardGroupOfPane } from "../../../../shared/board-groups";
import { useServerReachable } from "../../hooks/usePeers";
import { blockNameIn, type MoveSession } from "../../utils/block-move";
import { toHomeShortPath } from "../../utils/path";
import { Lamp } from "../Lamp";

/** Height of the strip, in px. The divider math subtracts it from a pane. */
export const PANE_RAIL_PX = 18;

/**
 * A pane's whole header on a tablet: lamp, name, where it is, and its size in
 * cells. Nothing in it is a button - the controls for the selected pane are
 * the header's, drawn once - so it costs one row of a terminal and hides none
 * of its text. Which pane is selected is told by the strip being lit.
 *
 * The strip is also what a pane is picked up by to move it, as the grip used
 * to be: a press that moves becomes a drag, one that does not just selects.
 */
export function PaneRail({
	blocks,
	block,
	active,
	right,
	onGripPress,
}: {
	blocks?: BlockInfo[];
	block?: BlockInfo;
	active: boolean;
	/** The right end: the size in cells, or what the pane is showing instead. */
	right?: string;
	onGripPress?: (e: React.PointerEvent) => void;
}) {
	const { t } = useTranslation();
	const name = block ? blockNameIn({ blocks } as MoveSession, block.blockId, t) : t("session.shell");
	const state = block ? boardGroupOfPane(block) : "idle";
	const path = block?.currentPath ? toHomeShortPath(block.currentPath) : "";
	// A server that has stopped answering leaves the state last reported, held
	// still, as the sessions list draws it: a sweep would say work is going on.
	const still = useServerReachable() === false;
	return (
		<div
			data-pane-rail
			data-onboarding={active && onGripPress ? "move-block" : undefined}
			onPointerDown={onGripPress}
			style={{
				height: PANE_RAIL_PX,
				...(onGripPress ? { touchAction: "none", WebkitTouchCallout: "none" } : {}),
			}}
			className={`flex shrink-0 items-center gap-[7px] overflow-hidden whitespace-nowrap pr-1.5 pl-2 font-mono text-[11px] leading-none ${
				onGripPress ? "cursor-grab" : ""
			} ${active ? "bg-th-surface-hover text-th-text" : "bg-th-bg text-th-text-muted"}`}
		>
			<Lamp state={state} size="sm" label={t(`board.${state}`)} still={still} />
			<b className={`shrink-0 font-semibold ${active ? "text-th-text" : "text-th-text-secondary"}`}>{name}</b>
			<span className="min-w-0 flex-1 truncate">{path}</span>
			{right && <span className="instrument shrink-0">{right}</span>}
		</div>
	);
}
