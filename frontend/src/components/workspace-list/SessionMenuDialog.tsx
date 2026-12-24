import { Plus, Trash2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { type BlockInfo, type SessionResponse, type SessionTheme } from "../../../../shared/types";
import { sessionTitle } from "../../utils/main-session";
import { fullPaneId } from "../../utils/pane-ids";
import { SESSION_ACCENTS } from "../../utils/session-colors";
import { fieldClass } from "../settings/parts";
import { Button } from "../ui/Button";
import { ColorSwatch } from "../ui/ColorSwatch";
import { Dialog } from "../ui/Dialog";
import { MenuItem } from "../ui/MenuItem";
import { Sheet } from "../ui/Sheet";
import { IdRow } from "./IdRow";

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
		<Dialog
			title={t("session.deleteConfirm", { name })}
			message={warning}
			confirmLabel={t("common.delete")}
			danger
			onConfirm={onDelete}
			onClose={onCancel}
		/>
	);
}

/** One line of text and the button that saves it; Enter saves too. */
function SavedField({
	label,
	hint,
	value: saved,
	required = false,
	placeholder,
	maxLength,
	onSave,
}: {
	label: string;
	hint?: ReactNode;
	value: string;
	/** An empty text is not saved. */
	required?: boolean;
	placeholder: string;
	maxLength?: number;
	onSave: (value: string) => void;
}) {
	const { t } = useTranslation();
	const id = useId();
	const [value, setValue] = useState(saved);
	const text = value.trim();
	const missing = required && !text;
	const save = () => {
		if (!missing) onSave(text);
	};
	return (
		<div>
			<label htmlFor={id} className="mb-1 block text-caption text-th-text-secondary">
				{label}
			</label>
			<div className="flex gap-2">
				<input
					id={id}
					type="text"
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
					}}
					placeholder={placeholder}
					maxLength={maxLength}
					aria-describedby={hint ? `${id}-hint` : undefined}
					className={`${fieldClass} min-w-0 flex-1`}
				/>
				<Button disabled={missing} onClick={save}>
					{t("common.save")}
				</Button>
			</div>
			{hint && (
				<p id={`${id}-hint`} className="mt-1 text-caption text-th-text-muted">
					{hint}
				</p>
			)}
		</div>
	);
}

/** What a long press on a session offers: its color, name, words, a new window, its ids, and deleting it. */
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
	const [askDelete, setAskDelete] = useState(false);
	const colorId = useId();
	const title = sessionTitle(session, t);

	return (
		<>
			<Sheet label={title} title width="sm" onClose={onCancel}>
				<div className="flex flex-col gap-4">
					<div role="group" aria-labelledby={colorId}>
						<p id={colorId} className="text-caption text-th-text-secondary">
							{t("session.colorTheme")}
						</p>
						{/* Ten choices: two even rows of five. */}
						<div className="grid grid-cols-5 justify-items-center">
							{THEME_OPTIONS.map((theme) => (
								<ColorSwatch
									key={theme ?? "none"}
									color={theme ? SESSION_ACCENTS[theme] : undefined}
									label={theme ? t(`theme.${theme}`) : t("common.none")}
									selected={(session.theme ?? null) === theme}
									onClick={() => onChangeTheme(theme)}
								/>
							))}
						</div>
					</div>

					{onChangeTitle && (
						<SavedField
							label={t("session.workspaceName")}
							// customTitle only appears from peers on older versions that still store one.
							value={session.customTitle || session.name}
							required
							placeholder={t("session.workspaceNamePlaceholder")}
							onSave={onChangeTitle}
						/>
					)}

					{/* This session's own words lead the bias sent with its
					    transcriptions; the shared glossary follows, so a short list is
					    worth more than a long one. */}
					{onChangeSttPrompt && (
						<SavedField
							label={t("session.sttPrompt")}
							hint={t("session.sttPromptHint")}
							value={session.sttPrompt || ""}
							placeholder={t("session.sttPromptPlaceholder")}
							maxLength={100}
							onSave={(words) => onChangeSttPrompt(words || null)}
						/>
					)}

					{/* A one-pane session has no pane rows to long-press, so its pane id
					    is offered here. */}
					<div className="flex flex-col gap-1.5">
						<IdRow label={t("session.workspaceId")} id={session.id} />
						{session.blocks?.length === 1 && (
							<IdRow label={t("session.blockId")} id={fullPaneId(session.id, session.blocks[0].blockId)} />
						)}
					</div>
				</div>

				<div className="-mx-3 mt-3 border-t border-th-border pt-1">
					{onCreateTab && (
						<MenuItem icon={<Plus />} onClick={onCreateTab}>
							{t("session.newTab")}
						</MenuItem>
					)}
					<MenuItem icon={<Trash2 />} danger onClick={() => setAskDelete(true)}>
						{t("session.deleteSession")}
					</MenuItem>
				</div>
			</Sheet>
			{askDelete && (
				<DeleteSessionDialog
					name={title}
					warning={t("session.deleteWarning")}
					onDelete={onDelete}
					onCancel={() => setAskDelete(false)}
				/>
			)}
		</>
	);
}
