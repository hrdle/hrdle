import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GlassesBatteryStatus } from "../../../../shared/types";
import { useMainSettings } from "../../hooks/useMainSettings";
import { API_BASE, authFetch } from "../../services/api";
import { formatRelativeTime } from "../../utils/format";
import { batteryView } from "../../utils/glasses-battery";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Group, Note, Row } from "./parts";

type TFunction = (key: string, options?: Record<string, unknown>) => string;

/**
 * The G2's battery in one line, as the glasses app last reported it. Null when
 * the app has never connected here: there is nothing to say about glasses
 * this server has not seen.
 */
export function batteryLine(
	battery: GlassesBatteryStatus | null | undefined,
	t: TFunction,
	language: string,
): string | null {
	if (!battery) return null;
	const view = batteryView(battery);
	if (view.kind === "live") {
		return view.charging
			? t("settings.glassesBatteryCharging", { level: view.level })
			: t("settings.glassesBatteryLive", { level: view.level });
	}
	if (view.kind === "lastKnown") {
		return t("settings.glassesBatteryAsOf", {
			level: view.level,
			when: formatRelativeTime(view.at, t, language),
		});
	}
	return t("settings.glassesBatteryUnknown");
}

/**
 * What to type into the Even app's custom agent settings: this server's
 * endpoint and the agent's own token. Copied rather than retyped, because the
 * token is 32 characters typed into another app on a phone.
 */
function EvenAgentGroup() {
	const { settings: main } = useMainSettings();
	const { t } = useTranslation();
	const [token, setToken] = useState<string | null>(null);
	const [mainEnabled, setMainEnabled] = useState(true);
	const [shown, setShown] = useState(false);
	const [confirmRotate, setConfirmRotate] = useState(false);
	const [error, setError] = useState(false);

	useEffect(() => {
		let cancelled = false;
		authFetch(`${API_BASE}/api/even-agent/config`)
			.then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
			.then((body: { token?: string; mainEnabled?: boolean }) => {
				if (cancelled) return;
				if (body.token) setToken(body.token);
				setMainEnabled(body.mainEnabled !== false);
			})
			.catch(() => {
				if (!cancelled) setError(true);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	// The page's own origin is the address the phone reaches this server at,
	// which is the one the Even app on that phone has to use.
	const url = `${API_BASE || window.location.origin}/api/even-agent/v1`;

	const rotate = async () => {
		setConfirmRotate(false);
		const res = await authFetch(`${API_BASE}/api/even-agent/token/rotate`, { method: "POST" }).catch(() => null);
		const body = res?.ok ? ((await res.json()) as { token?: string }) : null;
		if (body?.token) {
			setToken(body.token);
			setShown(true);
		} else {
			setError(true);
		}
	};

	if (error && !token) {
		return (
			<Group title={t("evenAgent.section")} scope="server">
				<Note role="alert">{t("evenAgent.loadFailed")}</Note>
			</Group>
		);
	}

	// The agent is answered by the main; with it off there is nothing to set up.
	if (!mainEnabled) {
		return (
			<Group title={t("evenAgent.section")} scope="server">
				<Note>
					{t(
						main?.available === false
							? "evenAgent.needsMainUnavailable"
							: "evenAgent.needsMain",
					)}
				</Note>
			</Group>
		);
	}

	return (
		<Group title={t("evenAgent.section")} scope="server">
			<div className="space-y-3 px-4 py-3">
				<p className="text-body text-th-text-muted">{t("evenAgent.hint")}</p>
				<CopyField label={t("evenAgent.url")} value={url} />
				<CopyField
					label={t("evenAgent.token")}
					value={token ?? ""}
					display={token ? (shown ? token : "•".repeat(12)) : "…"}
					extra={
						<IconButton
							label={shown ? t("evenAgent.hide") : t("evenAgent.show")}
							icon={shown ? <EyeOff /> : <Eye />}
							onClick={() => setShown((v) => !v)}
						/>
					}
				/>
				<div className="flex justify-end">
					<Button variant="danger" onClick={() => setConfirmRotate(true)} disabled={!token}>
						{t("evenAgent.rotate")}
					</Button>
				</div>
			</div>
			{confirmRotate && (
				<Dialog
					title={t("evenAgent.rotateTitle")}
					message={t("evenAgent.rotateConfirm")}
					confirmLabel={t("evenAgent.rotate")}
					danger
					onConfirm={() => void rotate()}
					onClose={() => setConfirmRotate(false)}
				/>
			)}
		</Group>
	);
}

function CopyField({
	label,
	value,
	display,
	extra,
}: {
	label: string;
	value: string;
	display?: string;
	extra?: React.ReactNode;
}) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(value);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			// No clipboard (an insecure origin, a denied permission): the value is
			// on screen and selectable, which is the fallback.
		}
	};

	return (
		<div className="space-y-1">
			<div className="text-caption text-th-text-muted">{label}</div>
			<div className="flex items-center gap-1 rounded-chip border border-th-border-dim bg-th-bg pl-3">
				<code className="min-w-0 flex-1 select-all break-all py-2 font-mono text-body text-th-text">
					{display ?? value}
				</code>
				{extra}
				<IconButton
					label={t("evenAgent.copy")}
					icon={copied ? <Check /> : <Copy />}
					onClick={() => void copy()}
					disabled={!value}
				/>
			</div>
		</div>
	);
}

/** The glasses: the G2 as this server last heard of it, and Even AI's agent. */
export function GlassesPage({ battery }: { battery: GlassesBatteryStatus | null | undefined }) {
	const { t, i18n } = useTranslation();
	const line = batteryLine(battery, t, i18n.language);
	return (
		<>
			{line && (
				<Group title={t("settings.glassesDevice")} scope="server">
					<Row label="G2" hint={t("settings.glassesDeviceHint")}>
						<span className="font-mono text-body tabular-nums text-th-text-secondary">{line}</span>
					</Row>
				</Group>
			)}
			<EvenAgentGroup />
		</>
	);
}
