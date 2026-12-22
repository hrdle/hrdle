/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type BlockInfo, type SessionResponse, type SessionTheme } from "../../../../shared/types";
import { fullPaneId } from "../../utils/pane-ids";
import { SESSION_ACCENTS } from "../../utils/session-colors";
import { IdRow } from "./IdRow";
import { sessionTitle } from "../../utils/main-session";

const THEME_OPTIONS: (SessionTheme | null)[] = [
	null,
	"red",
	"orange",
	"amber",
	"green",
	"teal",
	"blue",
	"indigo",
	"purple",
	"pink",
];


export function DeleteSessionDialog({
	name,
	warning,
	onDelete,
	onCancel,
}: {
	name: string;
	/** What deleting does, where that is more than taking it off the list. */
	warning?: string;
	onDelete: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslation();
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] animate-backdrop-in">
			<div className="bg-th-surface rounded-lg p-6 max-w-sm w-full mx-4 shadow-xl animate-modal-in">
				<h3 className="text-lg font-bold text-th-text mb-2">
					{t("session.deleteSession")}
				</h3>
				<p className="text-th-text-secondary mb-4">
					{t("session.deleteConfirm", { name })}
				</p>
				{warning && (
					<p className="text-sm text-th-text-secondary mb-6">{warning}</p>
				)}
				<div className="flex gap-3 justify-end">
					<button
						type="button"
						onClick={onCancel}
						className="px-4 py-2 bg-th-surface-active hover:bg-th-surface-active rounded font-medium transition-colors"
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						onClick={onDelete}
						className="px-4 py-2 border border-danger/40 text-danger hover:bg-danger/10 rounded font-medium transition-colors"
					>
						{t("common.delete")}
					</button>
				</div>
			</div>
		</div>
	);
}

// Session menu dialog (color change + title edit + delete)
export function SessionMenuDialog({
	session,
	onChangeTheme,
	onChangeTitle,
	onChangeSttPrompt,
	onCreateTab,
	onDelete,
	onCancel,
}: {
	session: SessionResponse & { blocks?: BlockInfo[] };
	onChangeTheme: (theme: SessionTheme | null) => void;
	onChangeTitle?: (title: string) => void;
	onChangeSttPrompt?: (prompt: string | null) => void;
	onCreateTab?: () => void;
	onDelete: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslation();
	const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
	// The workspace label is the name; customTitle only appears from peers on
	// older versions that still store one.
	const currentName = session.customTitle || session.name;
	const [titleValue, setTitleValue] = useState(currentName);
	const [sttPromptValue, setSttPromptValue] = useState(session.sttPrompt || "");

	if (showDeleteConfirm) {
		return (
			<DeleteSessionDialog
				name={session.name}
				warning={t("session.deleteWarning")}
				onDelete={onDelete}
				onCancel={() => setShowDeleteConfirm(false)}
			/>
		);
	}

	const getThemeLabel = (theme: SessionTheme | null) => {
		if (theme === null) return t("common.none");
		return t(`theme.${theme}`);
	};

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] animate-backdrop-in"
			onClick={onCancel}
		>
			<div
				className="bg-th-surface rounded-lg p-4 max-w-sm w-full mx-4 max-h-[calc(100%-2rem)] overflow-y-auto shadow-xl animate-modal-in"
				onClick={(e) => e.stopPropagation()}
			>
				<h3 className="text-lg font-bold text-th-text mb-3">{sessionTitle(session, t)}</h3>

				{/* A one-pane workspace has no pane rows to long-press, so its pane
				    id is offered here. */}
				<div className="mb-4 flex flex-col gap-1.5">
					<IdRow label={t("session.workspaceId")} id={session.id} />
					{session.blocks?.length === 1 && (
						<IdRow
							label={t("session.blockId")}
							id={fullPaneId(session.id, session.blocks[0].blockId)}
						/>
					)}
				</div>

				{/* Color picker */}
				<div className="mb-4">
					<p className="text-sm text-th-text-secondary mb-2">
						{t("session.colorTheme")}
					</p>
					<div className="flex flex-wrap gap-2">
						{THEME_OPTIONS.map((theme) => (
							<button
								type="button"
								key={theme ?? "none"}
								onClick={() => onChangeTheme(theme)}
								style={theme ? { backgroundColor: SESSION_ACCENTS[theme] } : undefined}
								className={`w-8 h-8 rounded-full border-2 transition-all ${
									theme === null
										? "bg-th-surface-active border-th-text-muted"
										: "border-transparent"
								} ${
									session.theme === theme ||
									(session.theme === undefined && theme === null)
										? "ring-2 ring-th-text ring-offset-2 ring-offset-th-surface"
										: "hover:scale-110"
								}`}
								title={getThemeLabel(theme)}
							/>
						))}
					</div>
				</div>

				{/* Name edit — writes through to the herdr workspace label */}
				{onChangeTitle && (
					<div className="mb-4">
						<p className="text-sm text-th-text-secondary mb-2">
							{t("session.workspaceName")}
						</p>
						<div className="flex gap-2">
							<input
								type="text"
								value={titleValue}
								onChange={(e) => setTitleValue(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && titleValue.trim()) {
										onChangeTitle(titleValue.trim());
									}
								}}
								placeholder={t("session.workspaceNamePlaceholder")}
								className="flex-1 bg-th-bg border border-th-border rounded px-2 py-1 text-sm text-th-text placeholder-th-text-muted focus:outline-none focus:border-th-text-muted"
							/>
							<button
								type="button"
								disabled={!titleValue.trim()}
								onClick={() => {
									if (titleValue.trim()) onChangeTitle(titleValue.trim());
								}}
								className="px-3 py-1 bg-key hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed text-key-text rounded text-sm font-medium transition-colors"
							>
								{t("common.save")}
							</button>
						</div>
					</div>
				)}

				{/* Speech-to-text vocabulary. This session's own words lead the bias
				    sent with its transcriptions; the shared glossary follows, so a
				    short list is worth more than a long one. */}
				{onChangeSttPrompt && (
					<div className="mb-4">
						<p className="text-sm text-th-text-secondary mb-2">
							{t("session.sttPrompt")}
						</p>
						<div className="flex gap-2">
							<input
								type="text"
								value={sttPromptValue}
								onChange={(e) => setSttPromptValue(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										onChangeSttPrompt(sttPromptValue.trim() || null);
									}
								}}
								placeholder={t("session.sttPromptPlaceholder")}
								maxLength={100}
								className="flex-1 bg-th-bg border border-th-border rounded px-2 py-1 text-sm text-th-text placeholder-th-text-muted focus:outline-none focus:border-th-text-muted"
							/>
							<button
								type="button"
								onClick={() => onChangeSttPrompt(sttPromptValue.trim() || null)}
								className="px-3 py-1 bg-key hover:opacity-90 text-key-text rounded text-sm font-medium transition-colors"
							>
								{t("common.save")}
							</button>
						</div>
						<p className="mt-1 text-[11px] text-th-text-muted">
							{t("session.sttPromptHint")}
						</p>
					</div>
				)}

				{/* New tab — always available so a single-tab workspace can grow one */}
				{onCreateTab && (
					<div className="mb-4">
						<button
							type="button"
							onClick={onCreateTab}
							className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-th-surface-active hover:bg-th-tint/[0.08] text-th-text text-sm font-medium transition-colors"
						>
							<Plus className="w-4 h-4" />
							{t("session.newTab")}
						</button>
					</div>
				)}

				{/* Actions */}
				<div className="flex gap-3 justify-between pt-3 border-t border-th-border">
					<button
						type="button"
						onClick={() => setShowDeleteConfirm(true)}
						className="px-4 py-2 bg-danger/30 hover:bg-danger/50 text-danger rounded font-medium transition-colors"
					>
						{t("common.delete")}
					</button>
					<button
						type="button"
						onClick={onCancel}
						className="px-4 py-2 bg-th-surface-active hover:bg-th-surface-active rounded font-medium transition-colors"
					>
						{t("common.close")}
					</button>
				</div>
			</div>
		</div>
	);
}
