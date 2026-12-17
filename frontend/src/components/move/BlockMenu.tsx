import { Move, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ExtendedSessionResponse } from "../../../../shared/types";
import { lastMove, openMoveSheet, undoMove } from "../../services/block-moves";
import { blockNameIn } from "../../utils/block-move";
import { sessionTitle } from "../../utils/main-session";
import { sessionKeyOf } from "../../utils/sessionKey";
import { Dialog } from "./Dialog";

const ROW =
	"flex min-h-12 w-full items-center gap-3 rounded-lg bg-th-surface-active px-4 text-left font-semibold hover:bg-th-surface-hover";

/** What can be done with one block, opened from the phone's bar or its block tabs. */
export function BlockMenu({
	session,
	blockId,
	phone,
	onClose,
}: {
	session: ExtendedSessionResponse;
	blockId: string;
	phone: boolean;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const name = blockNameIn(session, blockId, t);
	const undoable = lastMove();
	return (
		<Dialog label={name} phone={phone} onClose={onClose}>
			<h2 className="truncate text-lg font-bold">{name}</h2>
			<p className="mb-3 truncate text-[13px] text-th-text-muted">{sessionTitle(session, t)}</p>
			<div className="flex flex-col gap-2">
				<button
					type="button"
					className={ROW}
					data-testid="menu-move"
					onClick={() => openMoveSheet({ sessionKey: sessionKeyOf(session), blockId })}
				>
					<Move className="h-5 w-5" />
					{t("move.action")}
				</button>
				{undoable && (
					<button
						type="button"
						className={ROW}
						data-testid="menu-undo"
						onClick={() => {
							onClose();
							void undoMove(undoable);
						}}
					>
						<Undo2 className="h-5 w-5" />
						{t("move.undoLast")}
					</button>
				)}
				<button type="button" className={ROW} onClick={onClose}>
					<span className="w-5" />
					{t("common.cancel")}
				</button>
			</div>
		</Dialog>
	);
}
