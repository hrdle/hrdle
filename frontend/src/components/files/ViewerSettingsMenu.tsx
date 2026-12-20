import { Minus, Plus } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	MAX_FONTSIZE,
	MIN_FONTSIZE,
	useViewerSettings,
} from "../../hooks/useViewerSettings";
import { ICON_BUTTON_CLASS } from "../ui/IconButton";
import { Switch } from "../ui/Switch";
import { FilesPopover } from "./FilesPopover";

interface ViewerSettingsMenuProps {
	/** Word wrap is remembered per file name, as the viewers read it. */
	fileName: string;
	/** Which way the menu opens: up from a bottom bar, down from a header. */
	placement: "up" | "down";
}

/**
 * Text size and wrapping for the file on screen, from one button in the
 * toolbar. These used to float over the top-right of the text itself, where
 * they covered the end of the first lines and could not be moved.
 */
export function ViewerSettingsMenu({ fileName, placement }: ViewerSettingsMenuProps) {
	const { t } = useTranslation();
	const { fontSize, commitFontSize, wordWrap, toggleWordWrap } =
		useViewerSettings(fileName);
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);

	const step = `${ICON_BUTTON_CLASS} border border-th-border`;

	return (
		<FilesPopover
			open={open}
			onClose={close}
			placement={placement}
			className="w-64"
			trigger={
				<button
					type="button"
					onClick={() => setOpen((v) => !v)}
					aria-label={t("files.viewSettings")}
					title={t("files.viewSettings")}
					aria-expanded={open}
					className={`${ICON_BUTTON_CLASS} text-title font-semibold${open ? " bg-th-surface-active text-th-text" : ""}`}
				>
					Aa
				</button>
			}
		>
			<div className="flex min-h-tap items-center gap-1 pl-2.5 text-body text-th-text">
				{t("files.fontSize")}
				<div className="ml-auto flex items-center gap-1">
					<button
						type="button"
						aria-label={t("files.zoomOut")}
						disabled={fontSize <= MIN_FONTSIZE}
						onClick={() => commitFontSize(Math.max(MIN_FONTSIZE, fontSize - 1))}
						className={step}
					>
						<Minus />
					</button>
					<span className="instrument w-10 text-center font-mono text-caption text-th-text-secondary">
						{fontSize}px
					</span>
					<button
						type="button"
						aria-label={t("files.zoomIn")}
						disabled={fontSize >= MAX_FONTSIZE}
						onClick={() => commitFontSize(Math.min(MAX_FONTSIZE, fontSize + 1))}
						className={step}
					>
						<Plus />
					</button>
				</div>
			</div>
			<div className="flex min-h-tap items-center pl-2.5 text-body text-th-text">
				{t("files.wrap")}
				<Switch
					checked={wordWrap}
					onChange={() => toggleWordWrap()}
					label={t("files.wrap")}
					className="ml-auto"
				/>
			</div>
		</FilesPopover>
	);
}
