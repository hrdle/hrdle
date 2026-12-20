import { Check, ChevronDown } from "lucide-react";
import { useCallback, useState } from "react";
import type { ViewerSummary } from "../../../../shared/types";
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

function ViewerItem({
	checked,
	title,
	caption,
	onSelect,
	testId,
}: {
	checked: boolean;
	title: string;
	caption: string;
	onSelect: () => void;
	testId?: string;
}) {
	return (
		<button
			type="button"
			role="menuitemradio"
			aria-checked={checked}
			onClick={onSelect}
			data-testid={testId}
			className={`flex min-h-tap w-full items-center gap-2.5 rounded-control px-2.5 text-left text-body hover:bg-th-surface-hover active:bg-th-surface-active ${checked ? "bg-th-surface-hover" : ""}`}
		>
			<span className={`min-w-0 flex-1 truncate text-th-text ${checked ? "font-semibold" : ""}`}>{title}</span>
			<span className="shrink-0 text-caption text-th-text-muted">{caption}</span>
			<Check className={`h-4 w-4 shrink-0 text-th-text ${checked ? "" : "invisible"}`} aria-hidden="true" />
		</button>
	);
}

/**
 * How the open file is drawn: the built-in viewer, or one the main wrote for
 * files of this type. A file that may hold a secret is never opened in one
 * unless picked here, and the pick is not remembered.
 */
export function OpenWithMenu({
	path,
	peerId,
	viewers,
	chosen,
	sensitive,
	onChoose,
	onOpen,
	onLeave,
}: {
	path: string;
	peerId?: string;
	/** The main's viewers that open this file. */
	viewers: ViewerSummary[];
	/** The viewer it is shown in; null for the built-in one. */
	chosen: string | null;
	sensitive: boolean;
	onChoose: (viewer: string | null) => void;
	/** The menu is about to show: the list may have changed. */
	onOpen?: () => void;
	/** The file screen gets out of the way before the main comes forward. */
	onLeave: () => void;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const askMain = useAskMainForViewer(peerId, onLeave);
	const viewer = builtInViewerOf(path);
	const choose = (name: string | null) => {
		close();
		onChoose(name);
	};

	return (
		<FilesPopover
			open={open}
			onClose={close}
			placement="down"
			className="w-72"
			trigger={
				<button
					type="button"
					aria-expanded={open}
					aria-haspopup="menu"
					onClick={() => {
						if (!open) onOpen?.();
						setOpen((v) => !v);
					}}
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
				<ViewerItem
					checked={chosen === null}
					title={t(`files.viewers.${viewer}`)}
					caption={t("files.builtIn")}
					onSelect={() => choose(null)}
				/>
				{viewers.map((v) => (
					<ViewerItem
						key={v.name}
						checked={chosen === v.name}
						title={v.title}
						caption={t("files.viewerByMain")}
						onSelect={() => choose(v.name)}
						testId={`open-with-viewer-${v.name}`}
					/>
				))}
				{sensitive && viewers.length > 0 && (
					<p className="px-2.5 pt-1 pb-1.5 text-caption text-th-text-muted" data-testid="open-with-sensitive">
						{t("files.sensitiveViewerNote")}
					</p>
				)}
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
