import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { showToast } from "../utils/toast";
import { isTouchDevice } from "../utils/touch-device";
import { type LoadProgress, kanaKanji, percentOf, useDownloadFailed, useEngineState, useModelDownload } from "./kana-kanji";

/** The engine's start has no measure of its own: the download is done, so the bar is full. */
function percent(p: LoadProgress): number {
	return p.phase === "download" ? percentOf(p) : 100;
}

/**
 * Fetches and starts the conversion engine once the app is open, on a screen
 * that shows Hrdle's keyboard, and draws how far the download has got as a
 * line along the top edge: over every screen, and thin enough to hide nothing.
 */
export function ModelPreload() {
	const { t } = useTranslation();
	const download = useModelDownload();
	const failed = useDownloadFailed();
	const engine = useEngineState();
	const told = useRef(false);

	useEffect(() => {
		if (isTouchDevice()) kanaKanji.preload();
	}, []);

	// Said once a visit: the later tries are quiet, and Settings has the state.
	useEffect(() => {
		if (!failed || told.current || (engine !== "server" && engine !== "none")) return;
		told.current = true;
		showToast({ text: t(engine === "server" ? "softKeyboard.modelFailedServer" : "softKeyboard.modelFailed"), ms: 8000 });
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
			className="pointer-events-none fixed inset-x-0 top-0 z-[10011] h-[3px] bg-th-border"
		>
			<div className="h-full bg-th-text transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${value}%` }} />
		</div>
	);
}

/**
 * The same in the keyboard's band. It stays at the band's right end and comes
 * after everything in it, so no candidate or chip moves when it goes.
 */
export function ModelDownloadChip() {
	const { t } = useTranslation();
	const download = useModelDownload();
	if (!download) return null;
	const value = percent(download);
	return (
		<span
			data-model-download-chip
			className="pointer-events-none sticky right-0 ml-auto flex shrink-0 flex-col gap-1 bg-th-surface pl-2 text-[11px] text-th-text-secondary whitespace-nowrap"
		>
			<span className="tabular-nums">
				{download.phase === "download"
					? t("softKeyboard.modelDownloadPercent", { percent: value })
					: t("softKeyboard.modelStarting")}
			</span>
			<span aria-hidden="true" className="h-[3px] overflow-hidden rounded-full bg-th-border">
				<span className="block h-full bg-th-text" style={{ width: `${value}%` }} />
			</span>
		</span>
	);
}
