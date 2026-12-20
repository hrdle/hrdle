import { useTranslation } from "react-i18next";
import type { RexVersionStatus } from "../../../shared/types";
import { useWorkspaces } from "../hooks/useWorkspaces";
import { countLocalPanes } from "../utils/pane-count";
import { Dialog } from "./ui/Dialog";

/**
 * The question before Rex is updated or restarted on this server. Counted
 * from the session list, so "6 panes" is the six on screen in the list and
 * not a figure nobody can check.
 */
export function RexUpdateDialog({
	status,
	busy,
	onConfirm,
	onClose,
}: {
	status: RexVersionStatus;
	busy: boolean;
	onConfirm: () => void;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const { sessions } = useWorkspaces();
	const panes = countLocalPanes(sessions);
	const isNewRelease = status.updateAvailable === true;

	return (
		<Dialog
			title={
				isNewRelease
					? t("dashboard.rexUpdateConfirmTitle", { version: status.latestVersion })
					: t("dashboard.rexRestartConfirmTitle")
			}
			message={
				<>
					<p>{t("dashboard.rexUpdatePanes", { count: panes })}</p>
					<p className="mt-2">{t("dashboard.rexUpdateCost")}</p>
				</>
			}
			confirmLabel={isNewRelease ? t("dashboard.rexUpdateApply") : t("dashboard.rexRestartApply")}
			busy={busy}
			onConfirm={onConfirm}
			onClose={onClose}
		/>
	);
}
