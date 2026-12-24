import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePeers } from "../../hooks/usePeers";
import { useWorkspaces } from "../../hooks/useWorkspaces";
import { closeMoveUi, configureMoves, getMoveUi, subscribeMoveUi } from "../../services/block-moves";
import { blockOf } from "../../utils/block-move";
import { sessionKeyOf } from "../../utils/sessionKey";
import { MoveSheet } from "./MoveSheet";
import { MoveToastView } from "./MoveToastView";

/**
 * The move sheet and the toast, over whatever screen is up. The phone's block
 * menu is the layout's, which holds what its rows act on.
 */
export function MoveUi({ phone }: { phone: boolean }) {
	const { t } = useTranslation();
	const { peers } = usePeers();
	const { sessions } = useWorkspaces();
	const { toast, sheet } = useSyncExternalStore(subscribeMoveUi, getMoveUi);
	useEffect(() => configureMoves({ peers, t }), [peers, t]);

	const session = sheet && sessions.find((s) => sessionKeyOf(s) === sheet.sessionKey);
	const there = !!session && !!blockOf(session, sheet.blockId);
	// The block can be closed while the sheet is open. A menu stays: without
	// its block it keeps the rows that are not about one.
	const gone = !!sheet && sessions.length > 0 && !there;
	useEffect(() => {
		if (gone) closeMoveUi();
	}, [gone]);

	return (
		<>
			{there && sheet && (
				<MoveSheet
					key={`${sheet.sessionKey} ${sheet.blockId}`}
					session={session}
					blockId={sheet.blockId}
					sessions={sessions}
					phone={phone}
					onClose={closeMoveUi}
				/>
			)}
			{toast && <MoveToastView key={toast.id} toast={toast} phone={phone} />}
		</>
	);
}
