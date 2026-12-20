import { Check, ChevronDown } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshMainSettings, useMainSettings } from "../../hooks/useMainSettings";
import { requestMainChatInsert, requestOpenMain } from "../../utils/main-open";
import { buttonClass } from "../ui/Button";
import { builtInViewerOf, getFileName } from "./file-types";
import { FilesPopover } from "./FilesPopover";

/**
 * Asking this server's main for a viewer: the main is brought to the front
 * with a request for one in its composer, left for the person to finish.
 * Absent while the main is off, and for a peer's file, which this server's
 * main cannot read.
 */
function useAskMainForViewer(peerId: string | undefined, onBefore: () => void) {
	const { t } = useTranslation();
	const { settings } = useMainSettings();
	const on = !!settings?.available && settings.enabled;
	const ask = useCallback(
		async (path: string) => {
			const fresh = await refreshMainSettings();
			const id = fresh?.available && fresh.enabled ? fresh.workspaceId : undefined;
			if (!id) return;
			onBefore();
			requestOpenMain(id);
			requestMainChatInsert(id, t("files.askViewerPrompt", { path }));
		},
		[onBefore, t],
	);
	const remote = !!peerId && peerId !== "local";
	return on && !remote ? ask : undefined;
}

/**
 * How the open file is drawn. Only the built-in viewer exists so far; the
 * menu is where others will be chosen from.
 */
export function OpenWithMenu({
	path,
	peerId,
	onLeave,
}: {
	path: string;
	peerId?: string;
	/** The file screen gets out of the way before the main comes forward. */
	onLeave: () => void;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const askMain = useAskMainForViewer(peerId, onLeave);
	const viewer = builtInViewerOf(path);

	return (
		<FilesPopover
			open={open}
			onClose={close}
			placement="down"
			className="w-64"
			trigger={
				<button
					type="button"
					aria-expanded={open}
					aria-haspopup="menu"
					onClick={() => setOpen((v) => !v)}
					className={`${buttonClass("secondary")} gap-1.5 px-3 font-medium`}
					data-testid="open-with"
				>
					{t("files.openWith")}
					<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
				</button>
			}
		>
			<div role="menu" aria-label={t("files.openWith")}>
				<div className="px-2.5 pt-1.5 pb-1 text-caption text-th-text-muted">{t("files.openWith")}</div>
				<button
					type="button"
					role="menuitemradio"
					aria-checked="true"
					onClick={close}
					className="flex min-h-tap w-full items-center gap-2.5 rounded-control bg-th-surface-hover px-2.5 text-left text-body"
				>
					<span className="min-w-0 flex-1 truncate font-semibold text-th-text">
						{t(`files.viewers.${viewer}`)}
					</span>
					<span className="text-caption text-th-text-muted">{t("files.builtIn")}</span>
					<Check className="h-4 w-4 shrink-0 text-th-text" aria-hidden="true" />
				</button>
				{askMain && <div aria-hidden="true" className="mx-1 my-1 border-t border-th-border-dim" />}
				{askMain && (
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							close();
							void askMain(path);
						}}
						className="flex min-h-tap w-full items-center rounded-control px-2.5 text-left text-body text-th-text-soft hover:bg-th-surface-hover active:bg-th-surface-active"
						title={getFileName(path)}
					>
						{t("files.askMainForViewer")}
					</button>
				)}
			</div>
		</FilesPopover>
	);
}
