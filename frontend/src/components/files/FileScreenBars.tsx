import { ChevronLeft, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileChange } from "../../../../shared/types";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Segmented } from "../ui/Segmented";

/** Before a path on a machine that is not the open session's. */
export function MachineName({ name }: { name: string }) {
	return (
		<span
			className="max-w-[45%] shrink-0 truncate text-caption font-semibold text-th-text"
			title={name}
			data-testid="file-machine"
		>
			{name}
		</span>
	);
}

/**
 * The open file's header: where it is, what it is called, and what can be
 * done with it. Back is absent where the list stays on screen beside it.
 */
export function FileHeader({
	dir,
	machine,
	name,
	onBack,
	children,
}: {
	/** The folder, already shortened for display. */
	dir: string;
	/** The machine it is on, when that is not the open session's. */
	machine?: string;
	name: string;
	onBack?: () => void;
	/** Buttons on the right: Open with, the file's menu. */
	children?: ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<div
			className={`flex shrink-0 items-center gap-1 border-b border-th-border-dim py-1 pr-1 ${onBack ? "pl-1" : "pl-3"}`}
			data-testid="file-header"
		>
			{onBack && <IconButton label={t("common.back")} icon={<ChevronLeft />} onClick={onBack} />}
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-baseline gap-1.5">
					{machine && <MachineName name={machine} />}
					{dir && (
						// The end of a path says where the file is, so the start is
						// what gives way: right-to-left box, left-to-right text.
						<div
							className="min-w-0 truncate text-left font-mono text-caption text-th-text-muted [direction:rtl]"
							title={dir}
						>
							<bdi dir="ltr">{dir}</bdi>
						</div>
					)}
				</div>
				<div className="truncate text-title font-semibold text-th-text" title={name}>
					{name}
				</div>
			</div>
			{children}
		</div>
	);
}

export type FileMode = "preview" | "source" | "edit" | "diff";

/**
 * How the open file is shown: rendered, as text, being edited, or as the
 * agent's change to it. Only the ways this file has are offered.
 */
export function FileModeBar({
	modes,
	mode,
	onChange,
	diffStats,
	children,
}: {
	modes: readonly FileMode[];
	mode: FileMode;
	onChange: (mode: FileMode) => void;
	diffStats?: { added: number; removed: number };
	/** On the right of the segments: the text settings. */
	children?: ReactNode;
}) {
	const { t } = useTranslation();
	if (modes.length < 2 && !children) return null;
	const label = (m: FileMode): string => {
		if (m === "diff" && diffStats) return `${t("files.modeDiff")} +${diffStats.added} −${diffStats.removed}`;
		return t(`files.mode${m[0].toUpperCase()}${m.slice(1)}`);
	};
	return (
		<div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
			{modes.length > 1 && (
				<Segmented
					label={t("files.modeLabel")}
					value={mode}
					options={modes.map((m) => ({ value: m, label: label(m) }))}
					onChange={onChange}
					block
					// Each segment as wide as its words, the room left shared out:
					// four equal shares wrap "Preview" in half a tablet's row.
					className="min-w-0 flex-1 [&>button]:flex-auto [&>button]:whitespace-nowrap [&>button]:px-2"
				/>
			)}
			{modes.length < 2 && <span className="flex-1" />}
			{children}
		</div>
	);
}

function relativeWhen(timestamp: string, lang: string): string {
	const minutes = Math.round((Date.now() - new Date(timestamp).getTime()) / 60000);
	const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
	if (minutes < 60) return rtf.format(-minutes, "minute");
	if (minutes < 60 * 24) return rtf.format(-Math.round(minutes / 60), "hour");
	return rtf.format(-Math.round(minutes / 1440), "day");
}

/**
 * The agent wrote this file. The mark is a lit key, Done's light: the agent
 * finished something here and the person has not looked yet.
 */
export function AgentChangeStrip({
	change,
	lang,
	onShowDiff,
}: {
	change: FileChange;
	lang: string;
	/** Absent while the change is already on screen. */
	onShowDiff?: () => void;
}) {
	const { t } = useTranslation();
	const when = relativeWhen(change.timestamp, lang);
	return (
		<div
			className="mx-3 mb-1.5 flex min-h-tap shrink-0 items-center gap-2.5 rounded-control bg-th-surface py-0.5 pr-1 pl-3 text-body text-th-text-soft"
			data-testid="agent-change-strip"
		>
			<span aria-hidden="true" className="h-3 w-[5px] shrink-0 -skew-x-[14deg] bg-key" />
			<span className="min-w-0 flex-1 truncate">
				{change.toolName === "Write"
					? t("files.agentCreatedAt", { when })
					: t("files.agentEditedAt", { when })}
			</span>
			{onShowDiff && (
				<Button variant="quiet" className="px-3 underline underline-offset-2" onClick={onShowDiff}>
					{t("files.modeDiff")}
				</Button>
			)}
		</div>
	);
}

/** An edit of this file that was never saved, left by a page that has gone. */
export function KeptDraftStrip({
	at,
	lang,
	onContinue,
	onDiscard,
}: {
	at: number;
	lang: string;
	onContinue: () => void;
	onDiscard: () => void;
}) {
	const { t } = useTranslation();
	return (
		<div
			className="mx-3 mb-1.5 flex min-h-tap shrink-0 flex-wrap items-center gap-x-2.5 rounded-control bg-th-surface py-0.5 pr-1 pl-3 text-body text-th-text"
			data-testid="kept-draft-strip"
		>
			<span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-th-text" />
			<span className="min-w-[12rem] flex-1 py-1.5">
				{t("files.keptDraft", { when: relativeWhen(new Date(at).toISOString(), lang) })}
			</span>
			<div className="ml-auto flex">
				<Button variant="quiet" className="px-3" onClick={onDiscard}>
					{t("files.editDiscard")}
				</Button>
				<Button variant="quiet" className="px-3 underline underline-offset-2" onClick={onContinue}>
					{t("files.keptDraftContinue")}
				</Button>
			</div>
		</div>
	);
}

/**
 * The list's bar: the folder or the changes, and what can be done to the
 * folder on screen.
 */
export function FileListBar({
	listMode,
	onShowBrowser,
	onShowChanges,
	changesCount,
	onBack,
	children,
	onClose,
}: {
	listMode: "browser" | "changes";
	onShowBrowser: () => void;
	onShowChanges: () => void;
	changesCount: number;
	onBack?: () => void;
	/** Create, hidden files: only for the folder. */
	children?: ReactNode;
	/** Absent where the screen's header already leads out (a phone). */
	onClose?: () => void;
}) {
	const { t } = useTranslation();
	const changes = changesCount > 0 ? `${t("files.changes")} ${changesCount}` : t("files.changes");
	return (
		<div className="flex shrink-0 items-center gap-1 px-1 py-1" data-testid="file-list-bar">
			{onBack && <IconButton label={t("common.back")} icon={<ChevronLeft />} onClick={onBack} />}
			<Segmented
				label={t("files.title")}
				value={listMode}
				options={[
					{ value: "browser", label: t("files.browser") },
					{ value: "changes", label: changes },
				]}
				onChange={(v) => (v === "browser" ? onShowBrowser() : onShowChanges())}
				className="ml-1 shrink-0"
			/>
			<span className="flex-1" />
			{children}
			{onClose && <IconButton label={t("common.close")} icon={<X />} onClick={onClose} />}
		</div>
	);
}

/**
 * In place of the files of a session whose folder is not known. The folder may
 * still come, and the files with it, so the home is offered and not opened: a
 * session whose machine is away would otherwise wait here for good.
 */
export function FolderUnknown({ onOpenHome }: { onOpenHome: () => Promise<void> }) {
	const { t } = useTranslation();
	const [opening, setOpening] = useState(false);
	return (
		<div className="flex flex-col items-center gap-4 px-6 text-center">
			<p className="text-body text-th-text-secondary">{t("files.folderUnknown")}</p>
			<Button
				disabled={opening}
				onClick={() => {
					setOpening(true);
					void onOpenHome().finally(() => setOpening(false));
				}}
			>
				{t("files.openHome")}
			</Button>
		</div>
	);
}
