import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STT_MODELS, type SttModel, type SttProvider } from "../../../../shared/types";
import { VOICE_SILENCE_OPTIONS, setVoiceAutoSend, useVoiceAutoSend } from "../../hooks/useVoiceAutoSend";
import {
	LOCAL_STT_URL,
	type SttEndpoint,
	moveInOrder,
	putSttSettings,
	sttRequest,
	sttTried,
	useSttSettings,
} from "../../hooks/useSttSettings";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Segmented } from "../ui/Segmented";
import { Sheet } from "../ui/Sheet";
import { Switch } from "../ui/Switch";
import { Group, Note, Row, fieldClass } from "./parts";

const POLL_MS = 1000;

const megabytes = (bytes = 0) => `${Math.round(bytes / 1_000_000)} MB`;

function isHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

/** Whether a dictation in the chat ends and sends itself. Kept per device, as the text size is. */
function DictationGroup() {
	const { t } = useTranslation();
	const setting = useVoiceAutoSend();
	return (
		<Group title={t("speech.dictation")} scope="device">
			<Row
				label={t("speech.autoSend")}
				hint={t(setting.enabled ? "speech.autoSendHintOn" : "speech.autoSendHintOff")}
			>
				<Switch
					label={t("speech.autoSend")}
					checked={setting.enabled}
					onChange={(enabled) => setVoiceAutoSend({ ...setting, enabled })}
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
				<Row label={t("speech.continuous")} hint={setting.continuous ? t("speech.continuousHint") : undefined}>
					<Switch
						label={t("speech.continuous")}
						checked={setting.continuous}
						onChange={(continuous) => setVoiceAutoSend({ ...setting, continuous })}
					/>
				</Row>
			)}
		</Group>
	);
}

/**
 * A transcription server of the person's own: set, changed and removed here as
 * well as on the glasses app's screen.
 *
 * The key is write-only, as the Groq one is: an empty field keeps what is
 * stored, because the field is empty on every load and the other reading
 * would delete the key each time the URL was edited. Removing the URL removes
 * its key, which belonged to that server; its place in the order stays, so a
 * server set up again goes back where it was.
 */
function CustomServerSheet({
	endpoint,
	hasKey,
	onSaved,
	onClose,
}: {
	endpoint: SttEndpoint;
	hasKey: boolean;
	onSaved: () => Promise<void>;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const [url, setUrl] = useState(endpoint.url ?? "");
	const [model, setModel] = useState(endpoint.model ?? "");
	const [key, setKey] = useState("");
	const [status, setStatus] = useState<"invalid" | "failed" | null>(null);
	const [saving, setSaving] = useState(false);

	const run = async (patch: Record<string, unknown>) => {
		setSaving(true);
		setStatus(null);
		try {
			await putSttSettings(patch);
		} catch {
			setSaving(false);
			setStatus("failed");
			return;
		}
		await onSaved().catch(() => {});
		onClose();
	};

	const remove = () =>
		run({
			sttEndpointUrl: null,
			sttEndpointModel: null,
			sttEndpointKey: null,
		});

	const save = () => {
		const typed = url.trim();
		if (!typed) return remove();
		if (!isHttpUrl(typed)) {
			setStatus("invalid");
			return;
		}
		return run({
			sttEndpointUrl: typed,
			sttEndpointModel: model.trim() || null,
			...(key.trim() ? { sttEndpointKey: key.trim() } : {}),
			// With nothing arranged, the server puts a configured custom server
			// first. Saved with the order on screen, it stays where it was shown.
			sttOrder: endpoint.order,
		});
	};

	const changed = url.trim() !== (endpoint.url ?? "") || model.trim() !== (endpoint.model ?? "") || !!key.trim();

	return (
		<Sheet label={t("speech.custom.title")} title onClose={saving ? () => {} : onClose} width="sm">
			<form
				className="space-y-3"
				onSubmit={(e) => {
					e.preventDefault();
					void save();
				}}
			>
				<p className="text-body text-th-text-muted">{t("speech.custom.hint")}</p>
				<label className="block space-y-1">
					<span className="text-caption text-th-text-muted">{t("speech.custom.url")}</span>
					<input
						type="url"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						value={url}
						onChange={(e) => setUrl(e.target.value)}
						placeholder="https://..."
						className={fieldClass}
					/>
				</label>
				<label className="block space-y-1">
					<span className="text-caption text-th-text-muted">{t("speech.custom.model")}</span>
					<input
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={model}
						onChange={(e) => setModel(e.target.value)}
						placeholder="whisper-1"
						className={fieldClass}
					/>
				</label>
				<label className="block space-y-1">
					<span className="text-caption text-th-text-muted">{t("speech.custom.key")}</span>
					<input
						type="password"
						autoComplete="off"
						value={key}
						onChange={(e) => setKey(e.target.value)}
						placeholder={t(hasKey ? "speech.custom.keySet" : "speech.custom.keyNone")}
						className={fieldClass}
					/>
				</label>
				{status && (
					<p role="alert" className="text-body text-danger">
						{t(`speech.custom.${status}`)}
					</p>
				)}
				<div className="flex justify-end gap-2 pt-1">
					{endpoint.url && (
						<Button variant="danger" onClick={remove} disabled={saving} className="mr-auto">
							{t("speech.remove")}
						</Button>
					)}
					<Button variant="quiet" onClick={onClose} disabled={saving}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" disabled={saving || !changed}>
						{t("speech.custom.save")}
					</Button>
				</div>
			</form>
		</Sheet>
	);
}

/**
 * Where speech is written out, listed in the order an utterance tries them,
 * which the arrows rearrange. One not set up keeps its place, unnumbered, so
 * it is where it was put once it is set up.
 *
 * Installing Haas is a step of its own and choosing it another: it is a large
 * download of someone else's program, and having it must not move speech that
 * already goes somewhere.
 */
function TranscriptionGroup() {
	const { t } = useTranslation();
	const { state, unreadable, reload } = useSttSettings();
	const [confirming, setConfirming] = useState<"install" | "remove" | null>(null);
	const [editingCustom, setEditingCustom] = useState(false);
	const [failed, setFailed] = useState(false);
	const [model, setModel] = useState<SttModel | null>(null);
	// The order the last arrow press asked for. A second press before the
	// settings are read again moves from there, not from what is on screen.
	const asked = useRef<SttProvider[] | null>(null);

	const installing = state?.local.installing;
	useEffect(() => {
		if (!installing) return;
		const timer = setInterval(() => void reload(), POLL_MS);
		return () => clearInterval(timer);
	}, [installing, reload]);

	useEffect(() => setModel(state?.settings.sttModel ?? null), [state?.settings.sttModel]);

	if (!state) {
		return (
			<Group title={t("speech.destination")} scope="server">
				{unreadable ? (
					<Note role="alert">{t("speech.unreadable")}</Note>
				) : (
					<Note>{t("common.loading")}</Note>
				)}
			</Group>
		);
	}

	const { settings, local } = state;
	const endpoint = settings.sttEndpoint;

	const act = async (work: () => Promise<unknown>) => {
		setConfirming(null);
		setFailed(false);
		try {
			await work();
		} catch {
			setFailed(true);
		}
		await reload();
	};
	const install = () => act(() => sttRequest(`${LOCAL_STT_URL}/install`, { method: "POST" }));
	const removeLocal = () => act(() => sttRequest(LOCAL_STT_URL, { method: "DELETE" }));
	const move = (p: SttProvider, step: -1 | 1) => {
		const next = moveInOrder(asked.current ?? order, p, step);
		asked.current = next;
		return act(() => putSttSettings({ sttOrder: next })).finally(() => {
			if (asked.current === next) asked.current = null;
		});
	};
	const changeModel = async (next: SttModel) => {
		// Shown at once, and put back if the server did not take it: the next
		// utterance would use the old one.
		const previous = model;
		setModel(next);
		setFailed(false);
		try {
			await putSttSettings({ sttModel: next });
		} catch {
			setModel(previous);
			setFailed(true);
		}
		await reload();
	};

	// Whether Haas is there is read from Haas itself: the settings and the
	// engine are fetched side by side, and the settings can be a poll behind
	// the moment an install finishes.
	const providers = endpoint.providers.filter((p) => p !== "local");
	const tried = sttTried(
		{ ...endpoint, providers: local.installed ? [...providers, "local"] : providers },
		settings.hasApiKey,
	);
	// An engine with no build for this machine is not offered, unless it is
	// somehow placed first and has to be seen to be moved off. Left out, it
	// goes on at the end of what is saved.
	const shown = endpoint.order.filter((p) => p !== "local" || local.supported || p === endpoint.order[0]);
	const order = [...shown, ...endpoint.order.filter((p) => !shown.includes(p))];
	const setUp: Record<SttProvider, boolean> = {
		groq: settings.hasApiKey,
		custom: !!endpoint.url,
		local: local.installed,
	};

	const detail = (p: SttProvider): string => {
		if (p === "groq") return t(settings.hasApiKey ? "speech.groqKeySet" : "speech.groqKeyNone");
		if (p === "custom") return endpoint.url ? endpoint.url : t("speech.customNone");
		if (!local.supported) return t("speech.error.cannot-run");
		return local.installed
			? t("speech.installed", { disk: megabytes(local.installedBytes), memory: megabytes(local.memoryBytes) })
			: t("speech.localNone", { download: megabytes(local.downloadBytes) });
	};

	// A line too narrow for both breaks between them, not before the number.
	const version = [local.version?.model, local.version?.engine && `speech.cpp\u00a0${local.version.engine}`]
		.filter(Boolean)
		.join(" · ");

	const control = (p: SttProvider) => {
		if (p === "groq") {
			return (
				<Segmented
					label={t("speech.model")}
					value={model ?? settings.sttModel}
					options={STT_MODELS.map((m) => ({ value: m, label: m.replace(/^whisper-/, "") }))}
					onChange={(next) => void changeModel(next)}
				/>
			);
		}
		if (p === "custom") {
			return (
				<Button onClick={() => setEditingCustom(true)}>
					{t(endpoint.url ? "speech.customEdit" : "speech.customSetUp")}
				</Button>
			);
		}
		if (!local.supported || installing) return null;
		return local.installed ? (
			<Button variant="danger" onClick={() => setConfirming("remove")}>
				{t("speech.removeAsk")}
			</Button>
		) : (
			<Button onClick={() => setConfirming("install")}>{t("speech.installAsk")}</Button>
		);
	};

	const [first] = tried;

	return (
		<>
			<Group title={t("speech.destination")} scope="server">
				<ol aria-label={t("speech.destination")} className="divide-y divide-th-border-dim">
					{shown.map((p, index) => {
						const rank = tried.indexOf(p);
						const label = t(`speech.provider.${p}`);
						const own = control(p);
						return (
							<li
								key={p}
								aria-label={rank >= 0 ? `${rank + 1}. ${label}` : label}
								className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-2 pl-4"
							>
								{tried.length > 0 && (
									<span className="w-4 shrink-0 font-mono text-body tabular-nums text-th-text-muted">
										{rank >= 0 ? rank + 1 : ""}
									</span>
								)}
								<div className={`min-w-0 flex-1 basis-40 ${setUp[p] ? "" : "opacity-60"}`}>
									<div className={`text-title ${p === first ? "font-semibold" : ""} text-th-text`}>{label}</div>
									<div className="mt-0.5 text-body text-th-text-muted [overflow-wrap:anywhere]">{detail(p)}</div>
									{p === "local" && local.supported && version && (
										<div className="mt-0.5 text-body text-th-text-muted [overflow-wrap:anywhere]">{version}</div>
									)}
								</div>
								{/* On a phone the arrows stay beside the name and the control takes
								    the line below, so every row's arrows are in the same place. */}
								<div className="flex shrink-0 items-center sm:order-last">
									<IconButton
										label={t("speech.moveUp", { name: label })}
										icon={<ChevronUp />}
										onClick={() => void move(p, -1)}
										disabled={index === 0}
									/>
									<IconButton
										label={t("speech.moveDown", { name: label })}
										icon={<ChevronDown />}
										onClick={() => void move(p, 1)}
										disabled={index === shown.length - 1}
									/>
								</div>
								{own && (
									<div className={`w-full sm:ml-auto sm:w-auto sm:pl-0 ${tried.length > 0 ? "pl-7" : ""}`}>
										{own}
									</div>
								)}
								{p === "local" && installing && (
									<div className={`flex w-full items-center gap-3 ${tried.length > 0 ? "pl-7" : ""}`}>
										<div
											role="progressbar"
											aria-label={t("speech.installing")}
											aria-valuenow={installing.receivedBytes}
											aria-valuemin={0}
											aria-valuemax={installing.totalBytes}
											className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-th-surface-active"
										>
											<div
												className="h-full rounded-full bg-key transition-[width] duration-700"
												style={{ width: `${(100 * installing.receivedBytes) / installing.totalBytes}%` }}
											/>
										</div>
										<span className="font-mono text-caption tabular-nums text-th-text-muted">
											{t("speech.progress", {
												received: megabytes(installing.receivedBytes),
												total: megabytes(installing.totalBytes),
											})}
										</span>
										<Button variant="quiet" onClick={() => void removeLocal()}>
											{t("common.cancel")}
										</Button>
									</div>
								)}
							</li>
						);
					})}
				</ol>
				<Row
					label={t("speech.fallback")}
					hint={t(endpoint.fallback ? "speech.fallbackHint" : "speech.fallbackHintOff")}
				>
					<Switch
						label={t("speech.fallback")}
						checked={endpoint.fallback}
						onChange={(on) => void act(() => putSttSettings({ sttFallback: on ? "on" : "off" }))}
					/>
				</Row>
				{endpoint.localGone ? (
					<Note role="alert">{t("speech.hint.localGone")}</Note>
				) : (
					first === "local" && tried.length === 1 && <Note>{t("speech.hint.local")}</Note>
				)}
				<Row
					label={t("speech.bias")}
					hint={settings.sttBiasSource === "env" ? t("speech.biasEnvOff") : t("speech.biasHint")}
				>
					<Switch
						label={t("speech.bias")}
						checked={settings.sttBias}
						disabled={settings.sttBiasSource === "env"}
						onChange={(on) => void act(() => putSttSettings({ sttBias: on ? "on" : "off" }))}
					/>
				</Row>
				{(local.error || failed) && !installing && (
					<Note role="alert">{t(`speech.error.${failed ? "failed" : local.error}`)}</Note>
				)}
			</Group>
			<p className="px-1 text-body text-th-text-muted">
				{tried.length === 0
					? t(local.supported ? "speech.hint.unset" : "speech.hint.unsetNoLocal")
					: t("speech.orderHint")}
			</p>

			{confirming && (
				<Dialog
					title={t(confirming === "install" ? "speech.installTitle" : "speech.removeTitle")}
					message={
						confirming === "install"
							? t("speech.installConfirm", { download: megabytes(local.downloadBytes) })
							: t("speech.removeConfirm")
					}
					confirmLabel={t(confirming === "install" ? "speech.download" : "speech.remove")}
					danger={confirming === "remove"}
					onConfirm={() => void (confirming === "install" ? install() : removeLocal())}
					onClose={() => setConfirming(null)}
				/>
			)}
			{editingCustom && (
				<CustomServerSheet
					endpoint={endpoint}
					hasKey={settings.hasEndpointKey}
					onSaved={reload}
					onClose={() => setEditingCustom(false)}
				/>
			)}
		</>
	);
}

export function VoicePage() {
	return (
		<>
			<DictationGroup />
			<TranscriptionGroup />
		</>
	);
}
