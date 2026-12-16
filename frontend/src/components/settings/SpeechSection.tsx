import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LocalSttStatus, SttProvider } from "../../../../shared/types";
import { API_BASE, authFetch } from "../../services/api";
import { Group, Row, Segmented } from "./parts";

interface SttEndpoint {
	provider: SttProvider;
	/** Absent from a server older than this page. */
	providers?: SttProvider[];
	url: string | null;
}

const LOCAL_STT = `${API_BASE}/api/glasses/local-stt`;
const SETTINGS = `${API_BASE}/api/glasses/settings`;
const POLL_MS = 1000;

const megabytes = (bytes = 0) => `${Math.round(bytes / 1_000_000)} MB`;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await authFetch(url, init);
	if (!res.ok) throw new Error(String(res.status));
	return res.json();
}

const quietButton =
	"min-h-[44px] rounded-md px-3 text-[13px] text-th-text-muted hover:text-th-text-soft";
const actionButton = "min-h-[44px] rounded-md px-4 text-[13px] font-medium";

/**
 * Where speech is written out, and the engine this server can run for it.
 *
 * Installing is a step of its own and choosing it another: it is a large
 * download of someone else's program, and having it must not move speech that
 * already goes somewhere.
 */
export function SpeechSection() {
	const { t } = useTranslation();
	const [local, setLocal] = useState<LocalSttStatus | null>(null);
	const [endpoint, setEndpoint] = useState<SttEndpoint | null>(null);
	const [confirming, setConfirming] = useState<"install" | "remove" | null>(null);
	const [failed, setFailed] = useState(false);

	const load = useCallback(async () => {
		const [status, settings] = await Promise.all([
			request<LocalSttStatus>(LOCAL_STT),
			request<{ sttEndpoint: SttEndpoint }>(SETTINGS),
		]);
		setLocal(status);
		setEndpoint(settings.sttEndpoint);
	}, []);

	useEffect(() => {
		load().catch(() => {});
	}, [load]);

	const installing = local?.installing;
	const busy = !!installing;
	useEffect(() => {
		if (!busy) return;
		const timer = setInterval(() => load().catch(() => {}), POLL_MS);
		return () => clearInterval(timer);
	}, [busy, load]);

	if (!local || !endpoint) return null;

	const act = async (work: () => Promise<unknown>) => {
		setConfirming(null);
		setFailed(false);
		try {
			await work();
		} catch {
			setFailed(true);
		}
		await load().catch(() => {});
	};
	const install = () => act(() => request(`${LOCAL_STT}/install`, { method: "POST" }));
	const remove = () => act(() => request(LOCAL_STT, { method: "DELETE" }));
	const choose = (sttProvider: SttProvider) =>
		act(() =>
			request(SETTINGS, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sttProvider }),
			}),
		);

	const choices = (endpoint.providers ?? []).filter(
		(provider) => provider !== "custom" || endpoint.url || endpoint.provider === "custom",
	);
	if (choices.length < 2 && !local.supported) return null;

	return (
		<Group title={t("speech.section")}>
			{choices.length > 1 && (
				<Row label={t("speech.destination")}>
					<Segmented
						label={t("speech.destination")}
						value={endpoint.provider}
						options={choices.map((provider) => ({
							value: provider,
							label: t(`speech.provider.${provider}`),
						}))}
						onChange={choose}
					/>
				</Row>
			)}
			{local.supported && (
				<div className="space-y-2 px-4 py-3">
					<div className="text-sm text-th-text">{t("speech.localTitle")}</div>
					<p className="text-xs leading-relaxed text-th-text-muted">{t("speech.localHint")}</p>
					<p className="text-xs leading-relaxed text-th-text-muted">
						{local.installed
							? t("speech.installed", {
									disk: megabytes(local.installedBytes),
									memory: megabytes(local.memoryBytes),
								})
							: t("speech.cost", {
									download: megabytes(local.downloadBytes),
									memory: megabytes(local.memoryBytes),
								})}
					</p>
					{(local.error || failed) && !installing && (
						<p role="alert" className="text-xs text-red-400 light:text-red-700">
							{t(`speech.error.${local.error ?? "failed"}`)}
						</p>
					)}
					{installing ? (
						<div className="flex items-center gap-3">
							<div
								role="progressbar"
								aria-label={t("speech.installing")}
								aria-valuenow={installing.receivedBytes}
								aria-valuemin={0}
								aria-valuemax={installing.totalBytes}
								className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-th-tint/[0.12]"
							>
								<div
									className="h-full rounded-full bg-blue-600 transition-[width] duration-700"
									style={{ width: `${(100 * installing.receivedBytes) / installing.totalBytes}%` }}
								/>
							</div>
							<span className="text-xs tabular-nums text-th-text-muted">
								{t("speech.progress", {
									received: megabytes(installing.receivedBytes),
									total: megabytes(installing.totalBytes),
								})}
							</span>
							<button type="button" onClick={remove} className={quietButton}>
								{t("common.cancel")}
							</button>
						</div>
					) : confirming ? (
						<div className="space-y-1">
							<p className="text-xs text-th-text">
								{confirming === "install"
									? t("speech.installConfirm", { download: megabytes(local.downloadBytes) })
									: t("speech.removeConfirm")}
							</p>
							<div className="flex justify-end gap-2">
								<button type="button" onClick={() => setConfirming(null)} className={quietButton}>
									{t("common.cancel")}
								</button>
								<button
									type="button"
									onClick={confirming === "install" ? install : remove}
									className={`${actionButton} ${confirming === "install" ? "bg-blue-600 text-white" : "bg-red-600 text-white"}`}
								>
									{t(confirming === "install" ? "speech.download" : "speech.remove")}
								</button>
							</div>
						</div>
					) : (
						<div className="flex justify-end">
							<button
								type="button"
								onClick={() => setConfirming(local.installed ? "remove" : "install")}
								className={local.installed ? quietButton : `${actionButton} bg-blue-600 text-white`}
							>
								{t(local.installed ? "speech.remove" : "speech.install")}
							</button>
						</div>
					)}
				</div>
			)}
		</Group>
	);
}
