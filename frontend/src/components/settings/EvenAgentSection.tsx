import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { API_BASE, authFetch } from "../../services/api";
import { Group } from "./parts";

/**
 * What to type into the Even app's custom agent settings: this server's
 * endpoint and the agent's own token. Copied rather than retyped, because the
 * token is 32 characters typed into another app on a phone.
 */
export function EvenAgentSection() {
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

	if (error && !token) return null;

	// The agent is answered by the main; with it off there is nothing to set up.
	if (!mainEnabled) {
		return (
			<Group title={t("evenAgent.section")}>
				<p className="px-4 py-3 text-xs text-th-text-muted">{t("evenAgent.needsMain")}</p>
			</Group>
		);
	}

	return (
		<Group title={t("evenAgent.section")}>
			<div className="space-y-3 px-4 py-3">
				<p className="text-xs text-th-text-muted">{t("evenAgent.hint")}</p>
				<CopyField label={t("evenAgent.url")} value={url} />
				<CopyField
					label={t("evenAgent.token")}
					value={token ?? ""}
					display={token ? (shown ? token : "•".repeat(12)) : "…"}
					extra={
						<button
							type="button"
							onClick={() => setShown((v) => !v)}
							aria-label={shown ? t("evenAgent.hide") : t("evenAgent.show")}
							className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-th-text-muted hover:text-th-text"
						>
							{shown ? <EyeOff size={16} /> : <Eye size={16} />}
						</button>
					}
				/>
				<div className="flex items-center justify-end gap-2">
					{confirmRotate ? (
						<>
							<span className="mr-auto text-xs text-th-text-muted">{t("evenAgent.rotateConfirm")}</span>
							<button
								type="button"
								onClick={() => setConfirmRotate(false)}
								className="min-h-8 rounded-md px-3 text-[13px] text-th-text-muted hover:text-th-text-soft"
							>
								{t("common.cancel")}
							</button>
							<button
								type="button"
								onClick={rotate}
								className="min-h-8 rounded-md bg-red-600 px-3 text-[13px] font-medium text-white"
							>
								{t("evenAgent.rotate")}
							</button>
						</>
					) : (
						<button
							type="button"
							onClick={() => setConfirmRotate(true)}
							disabled={!token}
							className="min-h-8 rounded-md px-3 text-[13px] text-th-text-muted hover:text-th-text-soft disabled:opacity-50"
						>
							{t("evenAgent.rotate")}
						</button>
					)}
				</div>
			</div>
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
			<div className="text-xs text-th-text-soft">{label}</div>
			<div className="flex items-center gap-1 rounded-lg border border-th-border-dim bg-th-bg px-2">
				<code className="min-w-0 flex-1 select-all break-all py-2 font-mono text-[13px] text-th-text">
					{display ?? value}
				</code>
				{extra}
				<button
					type="button"
					onClick={copy}
					disabled={!value}
					aria-label={t("evenAgent.copy")}
					className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-th-text-muted hover:text-th-text disabled:opacity-50"
				>
					{copied ? <Check size={16} className="text-green-500" /> : <Copy size={16} />}
				</button>
			</div>
		</div>
	);
}
