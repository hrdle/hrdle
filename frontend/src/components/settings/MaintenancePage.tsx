import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HrdleUpdateStatus, RexVersionStatus } from "../../../../shared/types";
import { IDENTITY } from "../../../../shared/identity";
import { useRexApply } from "../../hooks/useRexApply";
import { storageKey } from "../../utils/app-storage";
import { logOutThisDevice } from "../../utils/logout";
import { nukeClientCache } from "../../utils/nuke-cache";
import { RexUpdateDialog } from "../RexUpdateDialog";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Group, Note, Row } from "./parts";

const API_BASE = import.meta.env.VITE_API_URL || "";

const ONBOARDING_KEY = storageKey("onboarding-completed");
const ONBOARDING_SESSIONLIST_KEY = storageKey("onboarding-sessionlist-completed");

/**
 * The server's version, from `/health` rather than the dashboard: the
 * dashboard's is a cached build, and a page that was just updated should read
 * the number the server is running now.
 */
export function useServerVersion(): string | null {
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

/** Whether Rex has something to apply: a newer release, or one installed and not yet running. */
export function rexPending(rex: RexVersionStatus | undefined): boolean {
	return !!rex && (rex.updateAvailable === true || rex.restartNeeded === true);
}

function RexRow({ rex, onApplied }: { rex: RexVersionStatus | undefined; onApplied: () => void }) {
	const { t } = useTranslation();
	const { apply, applying, error } = useRexApply(onApplied);
	const [confirming, setConfirming] = useState(false);
	const pending = rexPending(rex);

	const hint = !rex
		? "…"
		: rex.updateAvailable
			? t("settings.rexNewer", { from: rex.serverVersion, to: rex.latestVersion })
			: rex.restartNeeded && rex.binaryVersion
				? t("settings.rexRestartNeeded", { from: rex.serverVersion, to: rex.binaryVersion })
				: `v${rex.serverVersion}`;

	let control: React.ReactNode = null;
	if (rex && pending) {
		control = rex.canApply ? (
			<Button onClick={() => setConfirming(true)} disabled={applying}>
				{applying
					? t("dashboard.rexUpdateApplying")
					: rex.updateAvailable
						? t("settings.rexUpdateAsk")
						: t("settings.rexRestartAsk")}
			</Button>
		) : (
			<span className="text-body text-th-text-muted">
				{rex.install === "app"
					? t("dashboard.rexUpdateAppHint")
					: rex.install === "package"
						? t("dashboard.rexUpdatePackageHint")
						: t("dashboard.rexUpdateManualHint")}
			</span>
		);
	} else if (rex) {
		// No answer from the release feed is not the same as nothing newer.
		control = (
			<span className="font-mono text-body text-th-text-muted">
				{t(rex.updateAvailable === false ? "settings.upToDate" : "settings.latestUnknown")}
			</span>
		);
	}

	return (
		<>
			<Row label="Rex" hint={hint}>
				{control}
			</Row>
			{error && <Note role="alert">{t("dashboard.rexUpdateFailed", { error })}</Note>}
			{confirming && rex && (
				<RexUpdateDialog
					status={rex}
					busy={applying}
					onConfirm={() => {
						setConfirming(false);
						void apply();
					}}
					onClose={() => setConfirming(false)}
				/>
			)}
		</>
	);
}

export function MaintenancePage({
	hrdle,
	rex,
	onRexApplied,
	canLogOut,
}: {
	hrdle: HrdleUpdateStatus | undefined;
	rex: RexVersionStatus | undefined;
	onRexApplied: () => void;
	canLogOut: boolean;
}) {
	const { t } = useTranslation();
	const serverVersion = useServerVersion();
	const [ask, setAsk] = useState<"cache" | "tutorial" | "logout" | null>(null);
	const [clearing, setClearing] = useState(false);
	const [leaving, setLeaving] = useState(false);

	const clearCache = async () => {
		setClearing(true);
		try {
			await nukeClientCache();
		} catch (e) {
			console.error("Cache clear failed:", e);
			setClearing(false);
			setAsk(null);
		}
	};

	const resetTutorial = () => {
		localStorage.removeItem(ONBOARDING_KEY);
		localStorage.removeItem(ONBOARDING_SESSIONLIST_KEY);
		window.location.reload();
	};

	// Both numbers when they differ: a phone still on last release's bundle
	// otherwise reads the server's number and looks up to date.
	const stalePage = !!serverVersion && serverVersion !== __APP_VERSION__;
	const hrdleState = hrdle?.manualUpdate
		? t("settings.hrdleManual", { version: hrdle.latestVersion, command: `${IDENTITY.binaryName} update` })
		: hrdle?.updateAvailable
			? t("settings.hrdleNewer", { version: hrdle.latestVersion })
			: hrdle?.updateAvailable === false
				? t("settings.upToDate")
				: hrdle
					? t("settings.latestUnknown")
					: null;

	return (
		<>
			<Group title={t("settings.versions")}>
				<Row
					label={IDENTITY.productName}
					hint={t("settings.hrdleVersions", {
						server: serverVersion ? `v${serverVersion}` : "…",
						page: `v${__APP_VERSION__}`,
					})}
				>
					{hrdleState && <span className="font-mono text-body text-th-text-muted">{hrdleState}</span>}
				</Row>
				{stalePage && <Note>{t("settings.pageStale")}</Note>}
				<RexRow rex={rex} onApplied={onRexApplied} />
			</Group>

			<Group title={t("settings.thisDevice")} scope="device">
				<Row label={t("settings.clearCache")} hint={t("settings.clearCacheHint")}>
					<Button variant="danger" onClick={() => setAsk("cache")}>
						{t("settings.clearAsk")}
					</Button>
				</Row>
				<Row label={t("onboarding.resetTutorial")}>
					<Button onClick={() => setAsk("tutorial")}>{t("settings.resetAsk")}</Button>
				</Row>
				{canLogOut && (
					<Row label={t("settings.logOut")} hint={t("settings.logOutHint")}>
						<Button variant="danger" onClick={() => setAsk("logout")}>
							{t("settings.logOutAsk")}
						</Button>
					</Row>
				)}
			</Group>

			{ask === "cache" && (
				<Dialog
					title={t("settings.clearCacheTitle")}
					message={t("settings.clearCacheConfirm")}
					confirmLabel={t("settings.clearCacheVerb")}
					danger
					busy={clearing}
					onConfirm={() => void clearCache()}
					onClose={() => setAsk(null)}
				/>
			)}
			{ask === "logout" && (
				<Dialog
					title={t("settings.logOutTitle")}
					message={t("settings.logOutConfirm")}
					confirmLabel={t("settings.logOutVerb")}
					danger
					busy={leaving}
					onConfirm={() => {
						setLeaving(true);
						void logOutThisDevice();
					}}
					onClose={() => setAsk(null)}
				/>
			)}
			{ask === "tutorial" && (
				<Dialog
					title={t("settings.resetTutorialTitle")}
					message={t("onboarding.resetConfirm")}
					confirmLabel={t("settings.resetVerb")}
					onConfirm={resetTutorial}
					onClose={() => setAsk(null)}
				/>
			)}
		</>
	);
}
