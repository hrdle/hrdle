import { FilePlus, FolderPlus, Plus, Upload } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";
import { ICON_BUTTON_CLASS } from "../ui/IconButton";
import { MenuItem } from "../ui/MenuItem";
import { FilesPopover } from "./FilesPopover";

interface CreateMenuProps {
	placement: "up" | "down";
	uploading: boolean;
	/** Each resolves to an error message, or null once it is done. */
	onNewFile: (name: string) => Promise<string | null>;
	onNewFolder: (name: string) => Promise<string | null>;
	onUpload: () => void;
}

/** New file, new folder or upload, into the directory on screen. */
export function CreateMenu({
	placement,
	uploading,
	onNewFile,
	onNewFolder,
	onUpload,
}: CreateMenuProps) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const [naming, setNaming] = useState<"file" | "folder" | null>(null);
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const startNaming = (kind: "file" | "folder") => {
		setOpen(false);
		setName("");
		setError(null);
		setNaming(kind);
	};

	const submit = async () => {
		if (!naming || !name.trim()) return;
		setBusy(true);
		setError(null);
		const err = await (naming === "file" ? onNewFile : onNewFolder)(name.trim());
		setBusy(false);
		if (err) setError(err);
		else setNaming(null);
	};

	return (
		<>
			<FilesPopover
				open={open}
				onClose={close}
				placement={placement}
				className="w-56"
				trigger={
					<button
						type="button"
						onClick={() => setOpen((v) => !v)}
						aria-label={t("files.createMenu")}
						title={t("files.createMenu")}
						aria-expanded={open}
						className={`${ICON_BUTTON_CLASS}${open ? " bg-th-surface-active text-th-text" : ""}`}
					>
						<Plus />
					</button>
				}
			>
				<MenuItem icon={<FilePlus />} onClick={() => startNaming("file")}>
					{t("files.newFileItem")}
				</MenuItem>
				<MenuItem icon={<FolderPlus />} onClick={() => startNaming("folder")}>
					{t("files.newFolderItem")}
				</MenuItem>
				<MenuItem
					icon={<Upload />}
					disabled={uploading}
					onClick={() => {
						setOpen(false);
						onUpload();
					}}
				>
					{uploading ? t("files.uploading") : t("files.uploadItem")}
				</MenuItem>
			</FilesPopover>
			{naming && (
				<div
					className="fixed inset-0 z-[60] flex items-end justify-center bg-th-bg/60 sm:items-center"
					onClick={() => setNaming(null)}
					onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
					role="presentation"
				>
					<form
						className="w-full rounded-t-sheet border-t border-th-border bg-th-surface p-5 shadow-sheet sm:max-w-sm sm:rounded-sheet sm:border"
						onClick={(e) => e.stopPropagation()}
						onKeyDown={(e) => e.stopPropagation()}
						onSubmit={(e) => {
							e.preventDefault();
							void submit();
						}}
					>
						<label htmlFor="file-create-name" className="mb-2 block text-title font-semibold text-th-text">
							{naming === "file" ? t("files.newFileItem") : t("files.newFolderItem")}
						</label>
						<input
							id="file-create-name"
							// biome-ignore lint/a11y/noAutofocus: the sheet exists to type this one name
							autoFocus
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={naming === "file" ? "notes.md" : "drafts"}
							autoCapitalize="off"
							autoCorrect="off"
							spellCheck={false}
							className="h-tap w-full rounded-control border border-th-border bg-th-bg px-3 font-mono text-body text-th-text outline-none focus:border-th-text-muted"
						/>
						{error && <div className="mt-2 text-body text-danger">{error}</div>}
						<div className="mt-3 flex justify-end gap-2">
							<Button variant="quiet" onClick={() => setNaming(null)}>
								{t("common.cancel")}
							</Button>
							<Button type="submit" variant="primary" disabled={busy || !name.trim()}>
								{t("files.create")}
							</Button>
						</div>
					</form>
				</div>
			)}
		</>
	);
}
