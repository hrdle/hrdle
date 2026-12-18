import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LocalSttStatus, STT_PROVIDERS, type SttProvider } from "../../../../shared/types";
import { VOICE_SILENCE_OPTIONS, setVoiceAutoSend, useVoiceAutoSend } from "../../hooks/useVoiceAutoSend";
import { API_BASE, authFetch } from "../../services/api";
import { Group, Row, Segmented } from "./parts";

interface SttEndpoint {
	provider: SttProvider;
	providers: SttProvider[];
	url: string | null;
	model: string | null;
	/** Whether a failed utterance goes on to a stand-in. */
	fallback: boolean;
	/** Who hears an utterance, in order. Empty when nothing is set up. */
	route: string[];
}

interface SttSettings {
	sttEndpoint: SttEndpoint;
	hasApiKey: boolean;
	hasEndpointKey: boolean;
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

const putSettings = (patch: Record<string, unknown>) =>
	request<SttSettings>(SETTINGS, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(patch),
	});

const inputClass =
	"w-full rounded border border-th-border bg-th-bg px-3 py-2 text-sm text-th-text placeholder-th-text-muted focus:border-blue-500 focus:outline-none";

function isHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

const quietButton =
	"min-h-[44px] rounded-md px-3 text-[13px] text-th-text-muted hover:text-th-text-soft";
const actionButton = "min-h-[44px] rounded-md px-4 text-[13px] font-medium";

/** Whether a dictation in the chat ends and sends itself. Kept per device, as the text size is. */
function AutoSendRows() {
	const { t } = useTranslation();
	const setting = useVoiceAutoSend();
	return (
		<div className="pb-2.5">
			<Row label={t("speech.autoSend")}>
				<Segmented
					label={t("speech.autoSend")}
					value={setting.enabled ? "on" : "off"}
					options={[
						{ value: "off", label: t("speech.autoSendOff") },
						{ value: "on", label: t("speech.autoSendOn") },
					]}
					onChange={(next) => setVoiceAutoSend({ ...setting, enabled: next === "on" })}
				/>
			</Row>
			{setting.enabled && (
				<Row label={t("speech.silence")}>
					<Segmented
						label={t("speech.silence")}
						value={setting.silenceMs}
						options={VOICE_SILENCE_OPTIONS.map((ms) => ({
							value: ms,
							label: t("speech.silenceSeconds", { seconds: ms / 1000 }),
						}))}
						onChange={(silenceMs) => setVoiceAutoSend({ ...setting, silenceMs })}
					/>
				</Row>
			)}
			{setting.enabled && (
				<Row label={t("speech.continuous")}>
					<Segmented
						label={t("speech.continuous")}
						value={setting.continuous ? "on" : "off"}
						options={[
							{ value: "off", label: t("speech.autoSendOff") },
							{ value: "on", label: t("speech.autoSendOn") },
						]}
						onChange={(next) => setVoiceAutoSend({ ...setting, continuous: next === "on" })}
					/>
				</Row>
			)}
			{setting.enabled && setting.continuous && (
				<p className="px-4 pb-2 text-xs leading-relaxed text-th-text-muted">
					{t("speech.continuousHint")}
				</p>
			)}
			<p className="px-4 text-xs leading-relaxed text-th-text-muted">
				{t(setting.enabled ? "speech.autoSendHintOn" : "speech.autoSendHintOff")}
			</p>
		</div>
	);
}

/**
 * A transcription server of the person's own: set, changed and removed here as
 * well as on the glasses app's screen.
 *
 * The key is write-only, as the Groq one is: an empty field keeps what is
 * stored, because the field is empty on every load and the other reading
 * would delete the key each time the URL was edited. Removing the URL removes
 * its key, which belonged to that server, and moves speech off it when it was
 * the destination - a destination that no longer exists would otherwise stay
 * selected on screen while speech went to Groq.
 */
function CustomServer({
	endpoint,
	hasKey,
	onSaved,
}: {
	endpoint: SttEndpoint;
	hasKey: boolean;
	onSaved: () => Promise<void>;
}) {
	const { t } = useTranslation();
	const [url, setUrl] = useState(endpoint.url ?? "");
	const [model, setModel] = useState(endpoint.model ?? "");
	const [key, setKey] = useState("");
	const [status, setStatus] = useState<"saved" | "removed" | "invalid" | "failed" | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setUrl(endpoint.url ?? "");
		setModel(endpoint.model ?? "");
	}, [endpoint.url, endpoint.model]);

	const run = async (patch: Record<string, unknown>, done: "saved" | "removed") => {
		setSaving(true);
		setStatus(null);
		try {
			await putSettings(patch);
			setKey("");
			setStatus(done);
		} catch {
			setStatus("failed");
		}
		setSaving(false);
		await onSaved().catch(() => {});
	};

	const save = () => {
		const typed = url.trim();
		if (!typed) return remove();
		if (!isHttpUrl(typed)) {
			setStatus("invalid");
			return;
		}
		return run(
			{
				sttEndpointUrl: typed,
				sttEndpointModel: model.trim() || null,
				...(key.trim() ? { sttEndpointKey: key.trim() } : {}),
			},
			"saved",
		);
	};
	const remove = () =>
		run(
			{
				sttEndpointUrl: null,
				sttEndpointModel: null,
				sttEndpointKey: null,
				...(endpoint.provider === "custom" ? { sttProvider: null } : {}),
			},
			"removed",
		);

	const changed = url.trim() !== (endpoint.url ?? "") || model.trim() !== (endpoint.model ?? "") || !!key.trim();

	return (
		<div className="space-y-2 px-4 py-3">
			<div className="text-sm text-th-text">{t("speech.custom.title")}</div>
			<p className="text-xs leading-relaxed text-th-text-muted">{t("speech.custom.hint")}</p>
			<label className="block space-y-1">
				<span className="text-xs text-th-text-muted">{t("speech.custom.url")}</span>
				<input
					type="url"
					inputMode="url"
					autoComplete="off"
					spellCheck={false}
					value={url}
					onChange={(e) => setUrl(e.target.value)}
					placeholder="https://..."
					className={inputClass}
				/>
			</label>
			<label className="block space-y-1">
				<span className="text-xs text-th-text-muted">{t("speech.custom.model")}</span>
				<input
					type="text"
					autoComplete="off"
					spellCheck={false}
					value={model}
					onChange={(e) => setModel(e.target.value)}
					placeholder="whisper-1"
					className={inputClass}
				/>
			</label>
			<label className="block space-y-1">
				<span className="text-xs text-th-text-muted">{t("speech.custom.key")}</span>
				<input
					type="password"
					autoComplete="off"
					value={key}
					onChange={(e) => setKey(e.target.value)}
					placeholder={t(hasKey ? "speech.custom.keySet" : "speech.custom.keyNone")}
					className={inputClass}
				/>
			</label>
			{status && (
				<p
					role={status === "invalid" || status === "failed" ? "alert" : "status"}
					className={`text-xs ${
						status === "invalid" || status === "failed"
							? "text-red-400 light:text-red-700"
							: "text-th-text-muted"
					}`}
				>
					{t(`speech.custom.${status}`)}
				</p>
			)}
			<div className="flex justify-end gap-2">
				{endpoint.url && (
					<button type="button" onClick={remove} disabled={saving} className={quietButton}>
						{t("speech.remove")}
					</button>
				)}
				<button
					type="button"
					onClick={save}
					disabled={saving || !changed}
					className={`${actionButton} bg-blue-600 text-white disabled:opacity-40`}
				>
					{t("speech.custom.save")}
				</button>
			</div>
		</div>
	);
}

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
	const [hasGroqKey, setHasGroqKey] = useState(false);
	const [hasEndpointKey, setHasEndpointKey] = useState(false);
	const [confirming, setConfirming] = useState<"install" | "remove" | null>(null);
	const [failed, setFailed] = useState(false);

	const load = useCallback(async () => {
		const [status, settings] = await Promise.all([
			request<LocalSttStatus>(LOCAL_STT),
			request<SttSettings>(SETTINGS),
		]);
		setLocal(status);
		setEndpoint(settings.sttEndpoint);
		setHasGroqKey(settings.hasApiKey);
		setHasEndpointKey(settings.hasEndpointKey);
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

	if (!local || !endpoint) {
		return (
			<Group title={t("speech.section")}>
				<AutoSendRows />
			</Group>
		);
	}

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
	const choose = (sttProvider: SttProvider) => act(() => putSettings({ sttProvider }));
	const setFallback = (on: boolean) => act(() => putSettings({ sttFallback: on ? "on" : "off" }));

	// What is set up here. The one in force is always among them, or there is no
	// way to see it, and Groq is where an install with nothing set up points.
	const ready: Record<SttProvider, boolean> = {
		groq: hasGroqKey || !endpoint.url,
		custom: !!endpoint.url,
		local: endpoint.providers.includes("local"),
	};
	const choices = STT_PROVIDERS.filter(
		(provider) => ready[provider] || provider === endpoint.provider,
	);
	const [to, ...rest] = endpoint.route;
	// Every stand-in, in the order they are tried: Groq out of quota goes to
	// Haas first, and a custom server after it is still where speech can go.
	const next = rest.join(" → ");
	const hint = endpoint.provider === "local" ? "local" : !to ? "unset" : next ? "sentTwo" : "sent";

	return (
		<Group title={t("speech.section")}>
			<AutoSendRows />
			<div className="pb-2.5">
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
				{/* Speech kept on this machine has nowhere else to go. */}
				{endpoint.provider !== "local" && (
					<Row label={t("speech.fallback")}>
						<Segmented
							label={t("speech.fallback")}
							value={endpoint.fallback ? "on" : "off"}
							options={[
								{ value: "off", label: t("speech.autoSendOff") },
								{ value: "on", label: t("speech.autoSendOn") },
							]}
							onChange={(next) => setFallback(next === "on")}
						/>
					</Row>
				)}
				<p className="px-4 text-xs leading-relaxed text-th-text-muted">
					{t(`speech.hint.${hint}`, { to, next })}
				</p>
			</div>
			<CustomServer endpoint={endpoint} hasKey={hasEndpointKey} onSaved={load} />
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
