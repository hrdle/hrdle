import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMainSettings } from "../../hooks/useMainSettings";
import { markMainOpened, requestOpenMain } from "../../utils/main-open";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { Switch } from "../ui/Switch";
import { Group, Note, Row, fieldClass } from "./parts";

/**
 * The main: one folder whose workspace stays first in the list. A server
 * setting, so it reads the same on every device. Settings leaves the page
 * out on a server that does not offer it.
 */
export function MainPage() {
	const { t } = useTranslation();
	const { settings, update } = useMainSettings();
	const [dialogFolder, setDialogFolder] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!settings) return <Note>{t("common.loading")}</Note>;
	if (!settings.available) return <Note>{t("main.unavailable")}</Note>;

	const describe = (code: string) =>
		code === "invalid_folder" ? t("main.invalidFolder") : t("main.failed", { message: code });

	const turnOff = async () => {
		setBusy(true);
		setError(null);
		const result = await update({ enabled: false });
		setBusy(false);
		if (!result.ok) setError(describe(result.error));
	};

	const turnOn = async () => {
		if (dialogFolder === null) return;
		setBusy(true);
		setError(null);
		const result = await update({ enabled: true, folder: dialogFolder.trim() });
		setBusy(false);
		if (!result.ok) {
			setError(describe(result.error));
			return;
		}
		setDialogFolder(null);
		const next = result.settings;
		if (next.available && next.workspaceId) {
			markMainOpened(next.enabledAt);
			requestOpenMain(next.workspaceId);
		}
	};

	return (
		<>
			<Group scope="server">
				<Row label={t("main.switchLabel")} hint={t("main.switchHint")}>
					<Switch
						checked={settings.enabled}
						disabled={busy}
						label={t("main.switchLabel")}
						onChange={(next) => {
							if (next) {
								setError(null);
								setDialogFolder(settings.folder || settings.defaultFolder);
							} else {
								void turnOff();
							}
						}}
					/>
				</Row>
				{settings.enabled && (
					<>
						<Row label={t("main.folder")}>
							<span className="font-mono text-body text-th-text-secondary">{settings.folder}</span>
						</Row>
						<Row label={t("main.agent")}>
							<span className="text-body text-th-text-secondary">{t("main.agentClaude")}</span>
						</Row>
						<Note>{t("main.offNote", { folder: settings.folder })}</Note>
					</>
				)}
				{error && dialogFolder === null && <Note role="alert">{error}</Note>}
			</Group>

			{dialogFolder !== null && (
				<Sheet
					label={t("main.enableTitle")}
					title
					width="sm"
					onClose={() => {
						if (busy) return;
						setDialogFolder(null);
						setError(null);
					}}
				>
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							void turnOn();
						}}
					>
						<div className="space-y-1.5">
							<label htmlFor="main-folder" className="text-caption text-th-text-muted">
								{t("main.folder")}
							</label>
							<input
								id="main-folder"
								value={dialogFolder}
								onChange={(e) => setDialogFolder(e.target.value)}
								autoCapitalize="off"
								autoCorrect="off"
								spellCheck={false}
								className={`${fieldClass} font-mono`}
							/>
							<p className="text-body text-th-text-muted">{t("main.folderHint")}</p>
						</div>
						<div className="flex items-center justify-between text-body">
							<span className="text-th-text-muted">{t("main.agent")}</span>
							<span className="text-th-text">{t("main.agentClaude")}</span>
						</div>
						{error && (
							<p role="alert" className="text-body text-danger">
								{error}
							</p>
						)}
						<div className="flex justify-end gap-2 pt-1">
							<Button
								variant="quiet"
								onClick={() => {
									setDialogFolder(null);
									setError(null);
								}}
								disabled={busy}
							>
								{t("main.cancel")}
							</Button>
							<Button type="submit" variant="primary" disabled={busy || !dialogFolder.trim()}>
								{busy ? t("main.enabling") : t("main.enable")}
							</Button>
						</div>
					</form>
				</Sheet>
			)}
		</>
	);
}
