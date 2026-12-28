import { Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { KANA_DICTIONARY } from "../../../../shared/kana-dictionary";
import { KANA_KANJI_MODEL } from "../../../../shared/kana-kanji";
import { API_BASE } from "../../services/api";
import { CHAT_FONT_DEFAULT, useChatFontSize } from "../../hooks/useChatFontSize";
import { useTheme } from "../../hooks/useTheme";
import { useUiScale } from "../../hooks/useUiScale";
import { useWorkspaces } from "../../hooks/useWorkspaces";
import { type EngineState, type LoadProgress, percentOf, useDownloadFailed, useEngineProgress, useEngineState } from "../../keyboard/kana-kanji";
import { learned, useLearnedWords, useLearnedWordsFailed } from "../../keyboard/learned-words";
import { setEightWay, setLayerFlick, setMeasureTaps, setMozc, setPredictKeys, setPredictStrongly, setVibration, useEightWay, useLayerFlick, useMeasureTaps, useMozc, usePredictKeys, usePredictStrongly, useVibration } from "../../keyboard/eight-way";
import { CAUSES, clearTapStats, MISTAKES, summarize, useTapStats } from "../../keyboard/tap-stats";
import { setKeyboardSize, useKeyboardSize } from "../../keyboard/placement";
import { setFirstView, useFirstView } from "../../utils/first-view";
import { NOISES, THEME_INFO, THEMES, type Theme } from "../../utils/theme";
import { copyText } from "../../utils/clipboard";
import { showToast } from "../../utils/toast";
import { Lamp } from "../Lamp";
import {
	DEFAULT_FONT_SIZE,
	loadDefaultFontSize,
	MAX_FONT_SIZE,
	MIN_FONT_SIZE,
	setDefaultFontSize,
} from "../terminal-themes";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { Group, Row } from "./parts";

/**
 * A theme drawn in its own colours: the sample sets the theme's attributes on
 * itself, so the tokens inside it are that theme's whatever the page's is.
 * Night first, since it is the defaults every other theme starts from.
 */
function ThemeSample({ theme }: { theme: Theme }) {
	const inner =
		theme === "night" ? {} : { "data-palette": theme, ...(THEME_INFO[theme].scheme === "light" ? { "data-theme": "light" } : {}) };
	return (
		<div data-palette="night" className="overflow-hidden rounded-[9px]">
			{/* The theme's own variables, not the th-* utilities: those resolve
			    once on the root, so inside here they would still be the page's. */}
			<div
				{...inner}
				style={{ background: "var(--color-bg)", borderColor: "var(--color-border)" }}
				className="flex h-[86px] flex-col justify-center gap-2 rounded-[9px] border px-2.5"
			>
				<Lamp state="needsYou" size="sm" />
				<Lamp state="working" size="sm" still />
				<Lamp state="unseen" size="sm" />
			</div>
		</div>
	);
}

/** A size in px with a step down, a reset and a step up. */
function Stepper({
	value,
	atDefault,
	onStep,
	onReset,
	smaller,
	larger,
	reset,
}: {
	value: number;
	atDefault: boolean;
	onStep: (delta: number) => void;
	onReset: () => void;
	smaller: string;
	larger: string;
	reset: string;
}) {
	return (
		<span className="flex items-center gap-1">
			<IconButton label={smaller} icon={<Minus />} onClick={() => onStep(-1)} />
			<button
				type="button"
				onClick={onReset}
				aria-label={reset}
				title={reset}
				disabled={atDefault}
				className="min-h-tap w-14 rounded-control text-center font-mono text-body tabular-nums text-th-text hover:bg-th-surface-hover disabled:hover:bg-transparent"
			>
				{value}px
			</button>
			<IconButton label={larger} icon={<Plus />} onClick={() => onStep(1)} />
		</span>
	);
}

/**
 * The size a new session's terminal starts at. A session keeps its own size
 * once it has one, changed by pinching or Ctrl+=/-, so this never moves a
 * terminal already on screen.
 */
function TerminalFontRow() {
	const { t } = useTranslation();
	const { sessions } = useWorkspaces();
	const [size, setSize] = useState(loadDefaultFontSize);
	const change = (next: number) => {
		const clamped = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, next));
		setDefaultFontSize(
			clamped,
			sessions.map((s) => s.id),
		);
		setSize(clamped);
	};
	return (
		<Row label={t("settings.terminalFontSize")} hint={t("settings.terminalFontSizeHint")}>
			<Stepper
				value={size}
				atDefault={size === DEFAULT_FONT_SIZE}
				onStep={(delta) => change(size + delta)}
				onReset={() => change(DEFAULT_FONT_SIZE)}
				smaller={t("settings.terminalFontSmaller")}
				larger={t("settings.terminalFontLarger")}
				reset={t("settings.terminalFontReset")}
			/>
		</Row>
	);
}

function ThemeCards({ phone }: { phone: boolean }) {
	const { t } = useTranslation();
	const { theme, setTheme } = useTheme();
	return (
		<fieldset
			aria-label={t("settings.theme")}
			className={`m-0 grid min-w-0 gap-2.5 border-0 p-0 ${phone ? "grid-cols-2" : "grid-cols-4"}`}
		>
			{THEMES.map((value) => {
				const on = value === theme;
				return (
					<button
						key={value}
						type="button"
						aria-pressed={on}
						onClick={() => setTheme(value)}
						className={`flex min-w-0 flex-col gap-2 rounded-card border-[1.5px] p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-th-text ${
							on ? "border-th-text" : "border-th-border hover:border-th-text-muted"
						}`}
					>
						<ThemeSample theme={value} />
						<span className="flex items-center gap-2">
							<span className="text-title font-semibold text-th-text">{t(`appearance.themes.${value}`)}</span>
							{on && (
								<span className="ml-auto font-mono text-caption text-th-text">{t("settings.themeOn")}</span>
							)}
						</span>
					</button>
				);
			})}
		</fieldset>
	);
}

/** Where conversion runs, and how far the page's own engine has got while it loads. */
function engineLabel(t: TFunction, engine: EngineState, progress: LoadProgress | null, failed: boolean): string {
	if (progress && (engine === "loading" || engine === "server")) {
		const server = engine === "server";
		if (progress.phase === "start") return t(server ? "softKeyboard.engineServerWhileStarting" : "softKeyboard.engineStarting");
		return t(server ? "softKeyboard.engineServerWhileDownloading" : "softKeyboard.engineDownloading", {
			percent: percentOf(progress),
		});
	}
	if (failed && engine === "server") return t("softKeyboard.engineServerWillRetry");
	return t(`softKeyboard.engine${engine[0].toUpperCase()}${engine.slice(1)}`);
}

const TAP_LAYOUTS = ["kana", "alpha", "pc"] as const;
const TAP_GUESSING = ["off", "standard", "strong"] as const;

/** How often presses are put right and why, a row for each layout under each way of guessing. */
function TapStatsGroup() {
	const { t } = useTranslation();
	const on = useMeasureTaps();
	const stats = useTapStats();
	const rows = TAP_LAYOUTS.flatMap((layout) =>
		TAP_GUESSING.flatMap((guessing) => {
			const group = stats[`${layout}/${guessing}`];
			return group ? [{ layout, guessing, ...summarize([group]) }] : [];
		}),
	);
	const guessName = { off: "predictKeysOff", standard: "predictKeysUsual", strong: "predictKeysStrong" } as const;
	const px = (v: number) => Math.abs(v).toFixed(1);
	const to = (v: number, back: "left" | "up", on: "right" | "down") => t(`softKeyboard.tapsTo.${v < 0 ? back : on}`, { px: px(v) });
	const copy = async () => {
		const copied = await copyText(JSON.stringify(stats));
		showToast(copied ? { text: t("softKeyboard.tapsCopied") } : { text: t("softKeyboard.tapsCopyFailed"), error: true });
	};
	const clear = () => {
		const undo = clearTapStats();
		showToast({ text: t("softKeyboard.tapsCleared"), actions: [{ label: t("softKeyboard.forgottenUndo"), run: undo }] });
	};
	return (
		<Group title={t("softKeyboard.taps")} scope="device">
			<Row label={t("softKeyboard.measureTaps")} hint={t("softKeyboard.measureTapsHint")}>
				<Switch label={t("softKeyboard.measureTaps")} checked={on} onChange={setMeasureTaps} />
			</Row>
			{rows.map(({ layout, guessing, taps, redirected, causes, mean, spread }) => {
				const mistakes = MISTAKES.reduce((n, c) => n + causes[c], 0);
				return (
					<div key={`${layout}/${guessing}`} data-tap-stats={`${layout}/${guessing}`} className="space-y-1 px-4 py-3 text-body text-th-text-secondary">
						<p className="text-th-text">
							{t("softKeyboard.tapsOf", { layout: t(`softKeyboard.tapsLayout.${layout}`), guessing: t(`softKeyboard.${guessName[guessing]}`) })}
						</p>
						<p>{t("softKeyboard.tapsMistakes", { taps, mistakes, percent: ((100 * mistakes) / (taps || 1)).toFixed(1) })}</p>
						<p>{CAUSES.map((c) => t(`softKeyboard.tapsCause.${c}`, { count: causes[c] })).join(" / ")}</p>
						{guessing !== "off" && <p>{t("softKeyboard.tapsRedirected", { count: redirected })}</p>}
						<p>{t("softKeyboard.tapsOffset", { across: to(mean[0], "left", "right"), along: to(mean[1], "up", "down"), sx: px(spread[0]), sy: px(spread[1]) })}</p>
					</div>
				);
			})}
			{rows.length > 0 && (
				<div className="flex flex-wrap justify-end gap-2 px-4 py-3">
					<Button onClick={() => void copy()}>{t("softKeyboard.tapsCopy")}</Button>
					<Button variant="danger" onClick={clear}>
						{t("softKeyboard.tapsClear")}
					</Button>
				</div>
			)}
		</Group>
	);
}

/** Apart from the keyboard's other settings, which are this device's: the words are kept on the server. */
function LearnedWordsGroup() {
	const { t } = useTranslation();
	const count = useLearnedWords().length;
	const failed = useLearnedWordsFailed();
	const [asking, setAsking] = useState(false);
	const [clearing, setClearing] = useState(false);
	useEffect(() => void learned.load(true), []);
	const clear = async () => {
		setClearing(true);
		try {
			await learned.clear();
			showToast({ text: t("softKeyboard.learnedCleared") });
		} catch (err) {
			console.warn("keyboard: the learned words were not cleared:", String(err));
			showToast({ text: t("softKeyboard.learnedClearFailed"), error: true });
		}
		setClearing(false);
		setAsking(false);
	};
	return (
		<Group title={t("softKeyboard.learned")} scope="server">
			<Row label={failed ? t("softKeyboard.learnedUnread") : t("softKeyboard.learnedCount", { count })} hint={t("softKeyboard.learnedHint")}>
				<Button variant="danger" onClick={() => setAsking(true)} disabled={count === 0 && !failed}>
					{t("softKeyboard.learnedClear")}
				</Button>
			</Row>
			{asking && (
				<Dialog
					title={t("softKeyboard.learnedClearTitle")}
					message={failed ? t("softKeyboard.learnedClearUnread") : t("softKeyboard.learnedClearMessage", { count })}
					confirmLabel={t("softKeyboard.learnedClearVerb")}
					danger
					busy={clearing}
					onConfirm={() => void clear()}
					onClose={() => setAsking(false)}
				/>
			)}
		</Group>
	);
}

export function AppearancePage({ phone }: { phone: boolean }) {
	const { t, i18n } = useTranslation();
	const { noise, setNoise } = useTheme();
	const { scale, setScale, options: scaleOptions } = useUiScale();
	const keyboardSize = useKeyboardSize();
	const eightWay = useEightWay();
	const layerFlick = useLayerFlick();
	const withMozc = useMozc();
	const vibration = useVibration();
	const predictKeys = usePredictKeys();
	const predictStrongly = usePredictStrongly();
	const firstView = useFirstView();
	const engine = useEngineState();
	const engineProgress = useEngineProgress();
	const downloadFailed = useDownloadFailed();
	const { fontSize: chatFontSize, changeFontSize, resetFontSize } = useChatFontSize();

	const activeScale = scaleOptions.find((opt) => Math.abs(scale - opt) < 0.001) ?? scale;
	const language = i18n.language?.startsWith("ja") ? "ja" : "en";

	return (
		<>
			<Group title={t("settings.theme")} scope="device" plain>
				<ThemeCards phone={phone} />
			</Group>

			{noise && (
				<Group title={t("appearance.noise")} scope="device">
					<Row label={t("appearance.noise")} hint={t("settings.noiseHint")} stack={phone}>
						<Segmented
							label={t("appearance.noise")}
							value={noise}
							options={NOISES.map((value) => ({ value, label: t(`appearance.noises.${value}`) }))}
							onChange={setNoise}
						/>
					</Row>
				</Group>
			)}

			<Group title={t("settings.firstView")} scope="device">
				<Row label={t("settings.firstViewPanes")} hint={t("settings.firstViewHint")} stack={phone}>
					<Segmented
						label={t("settings.firstViewPanes")}
						value={firstView}
						options={[
							{ value: "terminal", label: t("pane.terminal") },
							{ value: "chat", label: t("pane.chat") },
						]}
						onChange={setFirstView}
					/>
				</Row>
			</Group>

			<Group title={t("settings.text")} scope="device">
				<TerminalFontRow />
				{/* Separate from the UI scale on purpose: that is how big this device
				    draws everything, this is how big the text being read is, and a
				    phone at arm's length wants the second larger alone. */}
				<Row label={t("appearance.chatFontSize")}>
					<Stepper
						value={chatFontSize}
						atDefault={chatFontSize === CHAT_FONT_DEFAULT}
						onStep={changeFontSize}
						onReset={resetFontSize}
						smaller={t("appearance.chatFontSmaller")}
						larger={t("appearance.chatFontLarger")}
						reset={t("appearance.chatFontReset")}
					/>
				</Row>
				<Row label={t("appearance.uiScale")} stack={phone}>
					<Segmented
						label={t("appearance.uiScale")}
						value={activeScale}
						options={scaleOptions.map((opt) => ({ value: opt, label: `${Math.round(opt * 100)}%` }))}
						onChange={setScale}
					/>
				</Row>
				<Row label={t("settings.language")} hint={t("settings.languageHint")}>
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
			</Group>

			<Group title={t("softKeyboard.setting")} scope="device">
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
							<div>
								{t("softKeyboard.dictionaryCredit")}{" "}
								<a href={KANA_DICTIONARY.source} target="_blank" rel="noreferrer" className="underline">
									{KANA_DICTIONARY.name}
								</a>
								{" · "}
								<a href={`${API_BASE}${KANA_DICTIONARY.licensePath}`} target="_blank" rel="noreferrer" className="underline">
									{KANA_DICTIONARY.license}
								</a>
							</div>
						</>
					}
				>
					<span className="text-body text-th-text-secondary">
						{engineLabel(t, engine, engineProgress, downloadFailed)}
					</span>
				</Row>
				<Row label={t("softKeyboard.size")} hint={t("softKeyboard.sizeHint")}>
					<Segmented
						label={t("softKeyboard.size")}
						value={keyboardSize}
						options={[
							{ value: "small", label: t("softKeyboard.sizeSmall") },
							{ value: "medium", label: t("softKeyboard.sizeMedium") },
							{ value: "large", label: t("softKeyboard.sizeLarge") },
						]}
						onChange={setKeyboardSize}
					/>
				</Row>
				<Row label={t("softKeyboard.eightWay")} hint={t("softKeyboard.eightWayHint")}>
					<Switch label={t("softKeyboard.eightWay")} checked={eightWay} onChange={setEightWay} />
				</Row>
				<Row label={t("softKeyboard.predictKeys")} hint={t("softKeyboard.predictKeysHint")}>
					<Segmented
						label={t("softKeyboard.predictKeys")}
						value={!predictKeys ? "off" : predictStrongly ? "strong" : "usual"}
						options={[
							{ value: "off", label: t("softKeyboard.predictKeysOff") },
							{ value: "usual", label: t("softKeyboard.predictKeysUsual") },
							{ value: "strong", label: t("softKeyboard.predictKeysStrong") },
						]}
						onChange={(value) => {
							setPredictKeys(value !== "off");
							setPredictStrongly(value === "strong");
						}}
					/>
				</Row>
				<Row label={t("softKeyboard.vibration")}>
					<Switch label={t("softKeyboard.vibration")} checked={vibration} onChange={setVibration} />
				</Row>
				<Row label={t("softKeyboard.mozc")} hint={t("softKeyboard.mozcHint")}>
					<Switch label={t("softKeyboard.mozc")} checked={withMozc} onChange={setMozc} />
				</Row>
				<Row label={t("softKeyboard.layerFlick")} hint={t("softKeyboard.layerFlickHint")}>
					<Switch label={t("softKeyboard.layerFlick")} checked={layerFlick} onChange={setLayerFlick} />
				</Row>
			</Group>

			<TapStatsGroup />

			<LearnedWordsGroup />
		</>
	);
}
