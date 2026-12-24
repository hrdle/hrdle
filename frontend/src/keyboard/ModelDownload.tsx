import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { showToast } from "../utils/toast";
import { isTouchDevice } from "../utils/touch-device";
import { type LoadProgress, kanaKanji, percentOf, useDownloadFailed, useEngineState, useModelDownload } from "./kana-kanji";
import { loadDictionary } from "./suggestions";

/** The engine's start has no measure of its own: the download is done, so the bar is full. */
function percent(p: LoadProgress): number {
	return p.phase === "download" ? percentOf(p) : 100;
}

/**
 * Fetches and starts the conversion engine once the app is open, on a screen
 * that shows Hrdle's keyboard, and draws how far the download has got as a
 * line along the top edge: over every screen, and thin enough to hide nothing.
 * Its colours are those of the speech model's bar in Settings.
 */
export function ModelPreload() {
	const { t } = useTranslation();
	const download = useModelDownload();
	const failed = useDownloadFailed();
	const engine = useEngineState();
	const told = useRef(false);

	useEffect(() => {
		if (!isTouchDevice()) return;
		void loadDictionary();
		kanaKanji.preload();
	}, []);

	// Said once a visit: the later tries are quiet, and Settings has the state.
	useEffect(() => {
		if (!failed || told.current || (engine !== "server" && engine !== "none")) return;
		told.current = true;
		showToast({ text: t(engine === "server" ? "softKeyboard.modelFailedServer" : "softKeyboard.modelFailed"), error: true });
	}, [failed, engine, t]);

	if (!download) return null;
	const value = percent(download);
	return (
		<div
			role="progressbar"
			aria-label={t("softKeyboard.modelDownload")}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={value}
			data-model-download
			className="pointer-events-none fixed inset-x-0 top-0 z-[10011] h-[3px] bg-th-surface-active"
		>
			<div className="h-full bg-key transition-[width] duration-700" style={{ width: `${value}%` }} />
		</div>
	);
}

/**
 * The same at the right end of the keyboard's band, beside what scrolls there
 * rather than over it, so nothing under it is hidden or moves when it goes.
 * `short` is the number alone, where keys at the band's end leave no room for a name.
 */
export function ModelDownloadChip({ short }: { short?: boolean }) {
	const { t } = useTranslation();
	const download = useModelDownload();
	if (!download) return null;
	const value = percent(download);
	return (
		<span
			data-model-download-chip
			aria-label={short ? t("softKeyboard.modelDownload") : undefined}
			role={short ? "img" : undefined}
			className="flex shrink-0 flex-col gap-1 pr-2 text-caption text-th-text-muted whitespace-nowrap"
		>
			<span>
				{short ? (
					<span className="font-mono tabular-nums">{value}%</span>
				) : download.phase === "download" ? (
					<>
						{t("softKeyboard.modelName")} <span className="font-mono tabular-nums">{value}%</span>
					</>
				) : (
					t("softKeyboard.modelStarting")
				)}
			</span>
			<span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-th-surface-active">
				<span className="block h-full rounded-full bg-key transition-[width] duration-700" style={{ width: `${value}%` }} />
			</span>
		</span>
	);
}
