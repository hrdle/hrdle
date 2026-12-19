import { Settings as SettingsIcon, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { setTerminalRenderer, useTerminalRendererSetting } from "../../cellwire/setting";
import { useTranslation } from "react-i18next";
import { setKeyboardChoice, useKeyboardChoice } from "../../keyboard/setting";
import { useEngineState } from "../../keyboard/kana-kanji";
import { KANA_KANJI_MODEL } from "../../../../shared/kana-kanji";
import { CHAT_FONT_DEFAULT, useChatFontSize } from "../../hooks/useChatFontSize";
import { useTheme } from "../../hooks/useTheme";
import { NOISES, THEMES } from "../../utils/theme";
import { useUiScale } from "../../hooks/useUiScale";
import { storageKey } from "../../utils/app-storage";
import { nukeClientCache } from "../../utils/nuke-cache";
import { resubscribeForRenderer } from "../../services/mux-connection";
import { EvenAgentSection } from "./EvenAgentSection";
import { MainSection } from "./MainSection";
import { Group, Row, Segmented } from "./parts";
import { SpeechSection } from "./SpeechSection";

const API_BASE = import.meta.env.VITE_API_URL || "";

const ONBOARDING_KEY = storageKey("onboarding-completed");
const ONBOARDING_SESSIONLIST_KEY = storageKey("onboarding-sessionlist-completed");

/**
 * The server's version, from `/health` rather than the dashboard: the dashboard
 * payload is usage, metrics and history, and this needs one string of it.
 */
function useServerVersion(): string | null {
	const [version, setVersion] = useState<string | null>(null);
	useEffect(() => {
		let cancelled = false;
		fetch(`${API_BASE}/health`)
			.then((r) => (r.ok ? r.json() : null))
			.then((body) => {
				if (!cancelled && typeof body?.version === "string") setVersion(body.version);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);
	return version;
}

function SettingsContent() {
	const { t, i18n } = useTranslation();
	const { theme, setTheme, noise, setNoise } = useTheme();
	const { scale, setScale, options: scaleOptions } = useUiScale();
	const renderer = useTerminalRendererSetting();
	const keyboard = useKeyboardChoice();
	const engine = useEngineState();
	const {
		fontSize: chatFontSize,
		changeFontSize: changeChatFontSize,
		resetFontSize: resetChatFontSize,
	} = useChatFontSize();
	const serverVersion = useServerVersion();
	const [showResetConfirm, setShowResetConfirm] = useState(false);
	const [cacheClearing, setCacheClearing] = useState(false);

	const handleClearCache = useCallback(async () => {
		setCacheClearing(true);
		try {
			await nukeClientCache();
		} catch (e) {
			console.error("Cache clear failed:", e);
			setCacheClearing(false);
		}
	}, []);

	const handleResetOnboarding = () => {
		localStorage.removeItem(ONBOARDING_KEY);
		localStorage.removeItem(ONBOARDING_SESSIONLIST_KEY);
		setShowResetConfirm(false);
		window.location.reload();
	};

	const activeScale =
		scaleOptions.find((opt) => Math.abs(scale - opt) < 0.001) ?? scale;
	const language = i18n.language?.startsWith("ja") ? "ja" : "en";
	const stepButton =
		"min-h-8 rounded-md px-3 text-[13px] text-th-text-muted transition-colors hover:text-th-text-soft";

	return (
		<div className="mx-auto max-w-lg space-y-6 px-4 py-5">
			<MainSection />
			<EvenAgentSection />
			<SpeechSection />

			<Group title={t("settings.appearance")}>
				<Row label={t("settings.theme")}>
					<Segmented
						label={t("settings.theme")}
						value={theme}
						options={THEMES.map((value) => ({ value, label: t(`appearance.themes.${value}`) }))}
						onChange={setTheme}
					/>
				</Row>
				{noise && (
					<Row label={t("appearance.noise")}>
						<Segmented
							label={t("appearance.noise")}
							value={noise}
							options={NOISES.map((value) => ({ value, label: t(`appearance.noises.${value}`) }))}
							onChange={setNoise}
						/>
					</Row>
				)}
				<Row label={t("settings.language")}>
					<Segmented
						label={t("settings.language")}
						value={language}
						options={[
							{ value: "ja", label: "日本語" },
							{ value: "en", label: "English" },
						]}
						onChange={(next) => i18n.changeLanguage(next)}
					/>
				</Row>
				<Row label={t("appearance.uiScale")}>
					<Segmented
						label={t("appearance.uiScale")}
						value={activeScale}
						options={scaleOptions.map((opt) => ({
							value: opt,
							label: `${Math.round(opt * 100)}%`,
						}))}
						onChange={setScale}
					/>
				</Row>
				<Row label={t("appearance.terminalRenderer")}>
					<Segmented
						label={t("appearance.terminalRenderer")}
						value={renderer}
						options={[
							{ value: "xterm", label: t("appearance.terminalRendererXterm") },
							{ value: "cells", label: t("appearance.terminalRendererCells") },
						]}
						onChange={(next) => {
							setTerminalRenderer(next);
							resubscribeForRenderer();
						}}
					/>
				</Row>
				<Row label={t("softKeyboard.setting")} hint={t("softKeyboard.settingHint")}>
					<Segmented
						label={t("softKeyboard.setting")}
						value={keyboard}
						options={[
							{ value: "own", label: t("softKeyboard.settingOwn") },
							{ value: "system", label: t("softKeyboard.settingSystem") },
						]}
						onChange={setKeyboardChoice}
					/>
				</Row>
				<Row
					label={t("softKeyboard.conversion")}
					hint={
						<>
							{t("softKeyboard.modelCredit", {
								name: KANA_KANJI_MODEL.name,
								author: KANA_KANJI_MODEL.author,
								license: KANA_KANJI_MODEL.license,
							})}{" "}
							<a href={KANA_KANJI_MODEL.source} target="_blank" rel="noreferrer" className="underline">
								Hugging Face
							</a>
							{" · "}
							<a href={KANA_KANJI_MODEL.licenseUrl} target="_blank" rel="noreferrer" className="underline">
								{KANA_KANJI_MODEL.license}
							</a>
						</>
					}
				>
					<span className="text-sm text-th-text-secondary">
						{t(`softKeyboard.engine${engine[0].toUpperCase()}${engine.slice(1)}`)}
					</span>
				</Row>
				{/* Separate from the UI scale on purpose: that is how big this device
				    draws everything, this is how big the text being read is, and a
				    phone at arm's length wants the second larger alone. */}
				<Row label={t("appearance.chatFontSize")}>
					<fieldset
						className="inline-flex items-center rounded-lg border-0 bg-th-tint/[0.05] p-0.5"
						aria-label={t("appearance.chatFontSize")}
					>
						<button
							type="button"
							onClick={() => changeChatFontSize(-1)}
							aria-label={t("appearance.chatFontSmaller")}
							className={stepButton}
						>
							−
						</button>
						<button
							type="button"
							onClick={resetChatFontSize}
							aria-label={t("appearance.chatFontReset")}
							className={`min-h-8 rounded-md px-3 text-[13px] tabular-nums transition-colors ${
								chatFontSize === CHAT_FONT_DEFAULT
									? "text-th-text-muted"
									: "bg-th-surface-active font-medium text-th-text light:bg-th-bg light:shadow-sm"
							}`}
						>
							{chatFontSize}px
						</button>
						<button
							type="button"
							onClick={() => changeChatFontSize(1)}
							aria-label={t("appearance.chatFontLarger")}
							className={stepButton}
						>
							＋
						</button>
					</fieldset>
				</Row>
			</Group>

			<Group title={t("settings.maintenance")}>
				<button
					type="button"
					onClick={() => setShowResetConfirm(true)}
					className="flex min-h-12 w-full items-center px-4 text-left text-sm text-th-text transition-colors hover:bg-th-surface-hover"
				>
					{t("onboarding.resetTutorial")}
				</button>
				<button
					type="button"
					onClick={handleClearCache}
					disabled={cacheClearing}
					className="flex min-h-12 w-full items-center px-4 text-left text-sm text-red-400 transition-colors hover:bg-th-surface-hover disabled:opacity-50 light:text-red-700"
				>
					{cacheClearing ? t("common.loading") : t("dashboard.clearCache")}
				</button>
			</Group>

			{/* Both numbers when they differ: a phone still on last release's bundle
			    otherwise reads the server's number and looks up to date. */}
			<Group title={t("settings.about")}>
				<Row label={t("settings.serverVersion")}>
					<span className="font-mono text-[13px] text-th-text-secondary">
						{serverVersion ? `v${serverVersion}` : "…"}
					</span>
				</Row>
				<Row label={t("settings.pageVersion")}>
					<span
						className={`font-mono text-[13px] ${
							serverVersion && serverVersion !== __APP_VERSION__
								? "text-amber-500 light:text-amber-700"
								: "text-th-text-secondary"
						}`}
					>
						v{__APP_VERSION__}
					</span>
				</Row>
			</Group>

			{showResetConfirm && (
				<div className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--color-overlay)]">
					<div className="mx-4 w-full max-w-xs rounded-md bg-th-surface p-4 shadow-xl">
						<h3 className="mb-2 text-sm font-medium text-th-text">
							{t("onboarding.resetTutorial")}
						</h3>
						<p className="mb-4 text-xs text-th-text-secondary">
							{t("onboarding.resetConfirm")}
						</p>
						<div className="flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setShowResetConfirm(false)}
								className="rounded bg-th-surface-active px-3 py-1.5 text-xs text-th-text transition-colors"
							>
								{t("common.cancel")}
							</button>
							<button
								type="button"
								onClick={handleResetOnboarding}
								className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white transition-colors hover:bg-blue-500"
							>
								{t("common.confirm")}
							</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

interface SettingsScreenProps {
	onClose: () => void;
	/** `full` covers the screen (a phone); `panel` sits beside the list. */
	variant: "full" | "panel";
}

/**
 * Settings, a screen of its own. They used to sit at the foot of the
 * dashboard, which is a page for reading what the machines are doing - a
 * theme switch under the disk usage was found by scrolling past everything
 * else, and only by someone who already knew it was there.
 */
export function SettingsScreen({ onClose, variant }: SettingsScreenProps) {
	const { t } = useTranslation();

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			onClose();
		};
		// Capture, so Escape closes this before the session modal under it.
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [onClose]);

	const header = (
		<div className="flex shrink-0 items-center justify-between gap-2 border-b border-th-tint/[0.06] px-4 py-3">
			<h1 className="inline-flex items-center gap-2 text-sm font-medium text-th-text">
				<SettingsIcon className="h-4 w-4 text-th-text-muted" />
				{t("settings.title")}
			</h1>
			<button
				type="button"
				onClick={onClose}
				aria-label={t("common.close")}
				className="rounded-lg p-2 text-th-text-muted transition-colors hover:bg-th-tint/[0.06] hover:text-th-text-soft"
			>
				<X className="h-5 w-5" />
			</button>
		</div>
	);

	if (variant === "full") {
		return (
			<div className="fixed inset-0 z-[70] flex flex-col bg-th-bg animate-modal-in">
				{header}
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-bottom-room">
					<SettingsContent />
				</div>
			</div>
		);
	}

	return (
		<div
			className="z-[60] flex w-[360px] shrink-0 flex-col border-l border-th-border bg-th-bg xl:w-[420px]"
		>
			{header}
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				<SettingsContent />
			</div>
		</div>
	);
}
