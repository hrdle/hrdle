import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMainSettings } from "../../hooks/useMainSettings";
import { markMainOpened, requestOpenMain } from "../../utils/main-open";
import { Group, Row } from "./parts";

function Switch({
	checked,
	disabled,
	label,
	onChange,
}: {
	checked: boolean;
	disabled?: boolean;
	label: string;
	onChange: (next: boolean) => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
				checked ? "bg-blue-600" : "bg-th-tint/[0.15]"
			}`}
		>
			<span
				className={`inline-block h-[22px] w-[22px] rounded-full bg-white shadow transition-transform ${
					checked ? "translate-x-[23px]" : "translate-x-[3px]"
				}`}
			/>
		</button>
	);
}

/**
 * The main: one folder whose workspace stays first in the list. A server
 * setting, so it reads the same on every device. Absent entirely on a server
 * that does not offer it.
 */
export function MainSection() {
	const { t } = useTranslation();
	const { settings, update } = useMainSettings();
	const [dialogFolder, setDialogFolder] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!settings?.available) return null;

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
			<Group title={t("main.section")}>
				<div className="flex items-center gap-4 px-4 py-3">
					<div className="min-w-0 flex-1">
						<div className="text-sm text-th-text">{t("main.switchLabel")}</div>
						<p className="mt-0.5 text-xs leading-relaxed text-th-text-muted">
							{t("main.switchHint")}
						</p>
					</div>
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
				</div>
				{settings.enabled && (
					<>
						<Row label={t("main.folder")}>
							<span className="font-mono text-[13px] text-th-text-secondary">
								{settings.folder}
							</span>
						</Row>
						<Row label={t("main.agent")}>
							<span className="text-[13px] text-th-text-secondary">
								{t("main.agentClaude")}
							</span>
						</Row>
						<p className="px-4 py-2.5 text-xs leading-relaxed text-th-text-muted">
							{t("main.offNote", { folder: settings.folder })}
						</p>
					</>
				)}
				{error && dialogFolder === null && (
					<p className="px-4 py-2.5 text-xs text-red-400 light:text-red-700">{error}</p>
				)}
			</Group>

			{dialogFolder !== null && (
				<div className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--color-overlay)] sm:items-center">
					<form
						className="w-full max-w-sm space-y-4 rounded-t-2xl bg-th-surface p-5 shadow-xl sm:mx-4 sm:rounded-2xl"
						onSubmit={(e) => {
							e.preventDefault();
							void turnOn();
						}}
					>
						<h3 className="text-base font-medium text-th-text">{t("main.enableTitle")}</h3>
						<div className="space-y-1.5">
							<label htmlFor="main-folder" className="text-xs text-th-text-muted">
								{t("main.folder")}
							</label>
							<input
								id="main-folder"
								value={dialogFolder}
								onChange={(e) => setDialogFolder(e.target.value)}
								autoCapitalize="off"
								autoCorrect="off"
								spellCheck={false}
								className="w-full rounded-lg border border-th-border bg-th-bg px-3 py-2.5 font-mono text-sm text-th-text focus:border-blue-500 focus:outline-none"
							/>
							<p className="text-xs leading-relaxed text-th-text-muted">{t("main.folderHint")}</p>
						</div>
						<div className="flex items-center justify-between text-sm">
							<span className="text-th-text-muted">{t("main.agent")}</span>
							<span className="text-th-text">{t("main.agentClaude")}</span>
						</div>
						{error && <p className="text-xs text-red-400 light:text-red-700">{error}</p>}
						<div className="flex justify-end gap-2 pt-1">
							<button
								type="button"
								onClick={() => {
									setDialogFolder(null);
									setError(null);
								}}
								disabled={busy}
								className="min-h-10 rounded-lg px-4 text-sm text-th-text-secondary transition-colors hover:bg-th-tint/[0.06]"
							>
								{t("main.cancel")}
							</button>
							<button
								type="submit"
								disabled={busy || !dialogFolder.trim()}
								className="min-h-10 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-50"
							>
								{busy ? t("main.enabling") : t("main.enable")}
							</button>
						</div>
					</form>
				</div>
			)}
		</>
	);
}
