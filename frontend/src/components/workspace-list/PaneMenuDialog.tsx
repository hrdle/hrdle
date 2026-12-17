/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IdRow } from "./IdRow";

const DESTRUCTIVE =
	"w-full min-h-[44px] px-4 rounded-md font-medium bg-red-600/20 hover:bg-red-600/30 text-red-400 light:text-red-700 transition-colors disabled:opacity-50";

const NEUTRAL =
	"w-full min-h-[44px] px-4 rounded-md font-medium bg-th-surface-active hover:bg-th-surface-hover text-th-text transition-colors";

/** A pane's menu: what it is called by a tool, and closing it or its window. */
export function PaneMenuDialog({
	name,
	sessionName,
	paneRef,
	last,
	window,
	error,
	onMove,
	onClosePane,
	onCloseWindow,
	onCancel,
}: {
	name: string;
	sessionName: string;
	paneRef: string;
	/** The session's only pane, which is closed by closing the session. */
	last: boolean;
	/** `only`: the session has no other window, so this one cannot be closed. */
	window?: { id: string; panes: { id: string; name: string; state?: string }[]; only: boolean };
	error: string | null;
	/** Absent where the block cannot be moved. */
	onMove?: () => void;
	onClosePane: () => Promise<void>;
	onCloseWindow: () => Promise<void>;
	onCancel: () => void;
}) {
	const { t } = useTranslation();
	// A second tap while the first is on its way would close something twice.
	const [busy, setBusy] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const once = (close: () => Promise<void>) => async () => {
		setBusy(true);
		await close();
		setBusy(false);
	};
	const closeWindow = once(onCloseWindow);
	const confirmation = confirming && window ? (
		<div data-testid="confirm-close-window">
			<p className="mb-2 text-[14px] text-th-text">{t("session.closeWindowConfirm")}</p>
			<ul className="mb-4 max-h-[40vh] overflow-y-auto rounded-md border border-th-border px-3 py-1.5 text-[14px] text-th-text">
				{window.panes.map((pane) => (
					<li key={pane.id} className="flex items-baseline gap-3 py-1">
						<span className="min-w-0 truncate">{pane.name}</span>
						{pane.state && (
							<span className="ml-auto shrink-0 text-[13px] text-th-text-muted">{pane.state}</span>
						)}
					</li>
				))}
			</ul>
			<div className="flex gap-2">
				<button type="button" onClick={onCancel} className={NEUTRAL}>
					{t("common.cancel")}
				</button>
				<button type="button" disabled={busy} onClick={closeWindow} className={DESTRUCTIVE}>
					{t("session.closeWindowBlocks", { count: window.panes.length })}
				</button>
			</div>
		</div>
	) : null;

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] animate-backdrop-in"
			onClick={onCancel}
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-label={name}
				className="bg-th-surface rounded-lg p-5 max-w-sm w-full mx-4 shadow-xl animate-modal-in"
				onClick={(e) => e.stopPropagation()}
			>
				<h3 className="text-lg font-bold text-th-text truncate">
					{confirming ? sessionName : name}
				</h3>
				<p className="mb-3 text-[13px] text-th-text-muted truncate">
					{confirming ? null : sessionName}
				</p>
				{!confirming && (
					<div className="mb-4 flex flex-col gap-1.5">
						<IdRow label={t("session.blockId")} id={paneRef} />
						{window && <IdRow label={t("session.windowId")} id={window.id} />}
					</div>
				)}
				{error && (
					<p
						role="alert"
						className="mb-4 rounded-md bg-red-500/15 px-3 py-2 text-[13px] text-red-400 light:text-red-700"
					>
						{error}
					</p>
				)}
				{confirmation ?? (
					<div className="flex flex-col gap-2">
						{onMove && (
							<button type="button" onClick={onMove} className={NEUTRAL} data-testid="menu-move">
								{t("move.action")}
							</button>
						)}
						{last ? (
							<p className="mb-2 text-[13px] text-th-text-muted">{t("session.closePaneLast")}</p>
						) : (
							<button type="button" disabled={busy} onClick={once(onClosePane)} className={DESTRUCTIVE}>
								{t("session.closeThisBlock")}
							</button>
						)}
						{window && !window.only && (
							<button type="button" disabled={busy} 
									// Several programs end at once, so it is asked twice.
									onClick={window.panes.length > 1 ? () => setConfirming(true) : closeWindow}
								 className={DESTRUCTIVE}>
								{t("session.closeWholeWindow", { count: window.panes.length })}
							</button>
						)}
						<button
							type="button"
							onClick={onCancel}
							className={NEUTRAL}
						>
							{t("common.cancel")}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
