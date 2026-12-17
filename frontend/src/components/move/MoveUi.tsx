import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePeers } from "../../hooks/usePeers";
import { useWorkspaces } from "../../hooks/useWorkspaces";
import { closeMoveUi, configureMoves, getMoveUi, subscribeMoveUi } from "../../services/block-moves";
import { blockOf } from "../../utils/block-move";
import { sessionKeyOf } from "../../utils/sessionKey";
import { BlockMenu } from "./BlockMenu";
import { MoveSheet } from "./MoveSheet";
import { MoveToastView } from "./MoveToastView";

/** The move sheet, the block menu and the toast, over whatever screen is up. */
export function MoveUi({ phone }: { phone: boolean }) {
	const { t } = useTranslation();
	const { peers } = usePeers();
	const { sessions } = useWorkspaces();
	const { toast, menu, sheet } = useSyncExternalStore(subscribeMoveUi, getMoveUi);
	useEffect(() => configureMoves({ peers, t }), [peers, t]);

	const target = sheet ?? menu;
	const session = target && sessions.find((s) => sessionKeyOf(s) === target.sessionKey);
	const there = !!session && !!blockOf(session, target.blockId);
	// The block can be closed while its menu is open.
	const gone = !!target && sessions.length > 0 && !there;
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
			{there && menu && <BlockMenu session={session} blockId={menu.blockId} phone={phone} onClose={closeMoveUi} />}
			{toast && <MoveToastView key={toast.id} toast={toast} phone={phone} />}
		</>
	);
}
