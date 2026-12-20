import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IDENTITY } from "../../../../shared/identity";
import { LOCAL_PEER_ID } from "../../../../shared/types";
import { useChatFontSize } from "../../hooks/useChatFontSize";
import { useDashboard } from "../../hooks/useDashboard";
import { useMainSettings } from "../../hooks/useMainSettings";
import { usePeers } from "../../hooks/usePeers";
import { useSttSettings } from "../../hooks/useSttSettings";
import { useTheme } from "../../hooks/useTheme";
import { useVoiceAutoSend } from "../../hooks/useVoiceAutoSend";
import { SETTINGS_PAGES, type SettingsPage } from "../../utils/settings-open";
import { PeerManager } from "../PeerManager";
import { IconButton } from "../ui/IconButton";
import { isTopModal, pushModal } from "../ui/Sheet";
import { AppearancePage } from "./AppearancePage";
import { batteryLine, GlassesPage } from "./GlassesPage";
import { MainPage } from "./MainPage";
import { MaintenancePage, rexPending } from "./MaintenancePage";
import { ScopeTag, type SettingScope } from "./parts";
import { VoicePage } from "./VoicePage";

const SCOPE: Record<SettingsPage, SettingScope> = {
	appearance: "device",
	voice: "both",
	main: "server",
	glasses: "server",
	machines: "server",
	maintenance: "both",
};

/** The phone's list, in boxes: what this device looks like, what the server runs, upkeep. */
const PHONE_GROUPS: SettingsPage[][] = [["appearance", "voice"], ["main", "glasses", "machines"], ["maintenance"]];

/**
 * Escape steps out of what is open, and only when nothing is laid over
 * Settings: a Dialog opened from a page takes Escape first.
 */
function useEscape(root: React.RefObject<HTMLElement | null>, onEscape: () => void) {
	const handler = useRef(onEscape);
	handler.current = onEscape;
	useEffect(() => {
		const el = root.current;
		const token = {
			el,
			contains: (other: unknown) => {
				const otherEl = (other as { el?: HTMLElement | null }).el;
				return !!el && !!otherEl && el !== otherEl && el.contains(otherEl);
			},
		};
		const pop = pushModal(token);
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || !isTopModal(token)) return;
			e.preventDefault();
			e.stopPropagation();
			handler.current();
		};
		// Capture, so Escape closes this before the session modal under it.
		window.addEventListener("keydown", onKey, true);
		return () => {
			pop();
			window.removeEventListener("keydown", onKey, true);
		};
	}, [root]);
}

interface Summaries {
	line: Record<SettingsPage, string | null>;
	available: Record<SettingsPage, boolean>;
	notice: Set<SettingsPage>;
}

/** Each page's current value in a line, for the phone's list. */
function useSummaries(): Summaries {
	const { t, i18n } = useTranslation();
	const { theme, noise } = useTheme();
	const { fontSize } = useChatFontSize();
	const voice = useVoiceAutoSend();
	const { state: stt } = useSttSettings();
	const { settings: main } = useMainSettings();
	const { peers } = usePeers();
	const { data } = useDashboard(60000);

	const remote = peers.filter((p) => p.id !== LOCAL_PEER_ID);
	const online = remote.filter((p) => p.status === "online").length;
	const route = stt?.settings.sttEndpoint.route ?? [];
	const rex = data?.rexVersion;
	// A newer Hrdle on the running line installs itself overnight; only one
	// that waits for a hand is worth a dot.
	const hrdleManual = data?.hrdleUpdate?.updateAvailable === true && data.hrdleUpdate.manualUpdate === true;

	return {
		line: {
			appearance: [
				t(`appearance.themes.${theme}`),
				noise ? t(`appearance.noises.${noise}`) : null,
				t("settings.chatTextSummary", { size: fontSize }),
			]
				.filter(Boolean)
				.join(" · "),
			voice: [
				voice.enabled
					? t("settings.voiceAutoSend", { seconds: voice.silenceMs / 1000 })
					: t("settings.voiceManual"),
				route.length ? route.join(" → ") : null,
			]
				.filter(Boolean)
				.join(" · "),
			main: main?.available ? (main.enabled ? `${t("settings.on")} · ${main.folder}` : t("settings.off")) : null,
			glasses: batteryLine(data?.glassesBattery, t, i18n.language) ?? t("settings.glassesNone"),
			machines: remote.length
				? t("settings.machinesSummary", { count: peers.length, online })
				: t("settings.machinesAlone"),
			maintenance: rexPending(rex)
				? rex?.updateAvailable
					? t("settings.rexAvailable", { version: rex.latestVersion })
					: t("settings.rexRestartPending")
				: hrdleManual
					? `${IDENTITY.productName} ${t("settings.hrdleNewer", { version: data?.hrdleUpdate?.latestVersion })}`
					: `${IDENTITY.productName} v${__APP_VERSION__}`,
		},
		available: {
			appearance: true,
			voice: true,
			// A server that does not offer the main has nothing to show there.
			main: main?.available !== false,
			glasses: true,
			machines: true,
			maintenance: true,
		},
		notice: new Set<SettingsPage>(rexPending(rex) || hrdleManual ? ["maintenance"] : []),
	};
}

function PageBody({ page, phone }: { page: SettingsPage; phone: boolean }) {
	const { data, refetch } = useDashboard(60000);
	switch (page) {
		case "appearance":
			return <AppearancePage phone={phone} />;
		case "voice":
			return <VoicePage />;
		case "main":
			return <MainPage />;
		case "glasses":
			return <GlassesPage battery={data?.glassesBattery} />;
		case "machines":
			return <PeerManager />;
		case "maintenance":
			return (
				<MaintenancePage hrdle={data?.hrdleUpdate} rex={data?.rexVersion} onRexApplied={() => void refetch()} />
			);
	}
}

function NoticeDot() {
	const { t } = useTranslation();
	return <span role="img" aria-label={t("settings.notice")} className="h-2 w-2 shrink-0 rounded-full bg-key glow-key" />;
}

function PhoneHeader({
	title,
	onBack,
	backLabel,
	aside,
}: {
	title: string;
	onBack: () => void;
	backLabel: string;
	aside?: ReactNode;
}) {
	return (
		<div className="flex shrink-0 items-center gap-1 border-b border-th-border-dim px-1.5 py-1">
			<IconButton label={backLabel} icon={<ChevronLeft />} onClick={onBack} />
			<h1 className="min-w-0 flex-1 truncate text-heading font-semibold text-th-text">{title}</h1>
			{aside && <span className="pr-3">{aside}</span>}
		</div>
	);
}

interface SettingsScreenProps {
	onClose: () => void;
	/** A phone opens on its list unless a page is named; a tablet on Appearance. */
	initialPage?: SettingsPage;
	phone: boolean;
}

/**
 * Settings, over the whole screen. A tablet lists the pages on the left and
 * shows one on the right; a phone opens on the list, each page a screen of
 * its own. Every group says where it takes effect (this device or this
 * server), because a theme follows the browser and the main follows the
 * server, and nothing else on screen tells the two apart.
 */
export function SettingsScreen({ onClose, initialPage, phone }: SettingsScreenProps) {
	const { t } = useTranslation();
	const root = useRef<HTMLDivElement>(null);
	const scroller = useRef<HTMLElement>(null);
	const summaries = useSummaries();
	const pages = SETTINGS_PAGES.filter((p) => summaries.available[p]);
	const [page, setPage] = useState<SettingsPage | null>(initialPage ?? (phone ? null : "appearance"));
	const title = (p: SettingsPage) => t(`settings.pages.${p}`);

	useEscape(root, () => {
		if (phone && page) setPage(null);
		else onClose();
	});

	// A page opens at its top, whatever the last one was scrolled to.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the page is what moves it
	useEffect(() => {
		scroller.current?.scrollTo({ top: 0 });
	}, [page]);

	if (phone) {
		return (
			<div
				ref={root}
				role="dialog"
				aria-modal="true"
				aria-label={page ? title(page) : t("settings.title")}
				className="fixed inset-0 z-[70] flex flex-col bg-th-bg animate-modal-in"
			>
				{page ? (
					<PhoneHeader
						title={title(page)}
						onBack={() => setPage(null)}
						backLabel={t("settings.backToList")}
						aside={SCOPE[page] !== "both" ? <ScopeTag scope={SCOPE[page]} /> : undefined}
					/>
				) : (
					<PhoneHeader title={t("settings.title")} onBack={onClose} backLabel={t("common.close")} />
				)}
				<main ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-bottom-room">
					{page ? (
						<div className="space-y-6 px-4 py-5">
							<PageBody page={page} phone />
						</div>
					) : (
						<div className="space-y-3.5 px-4 py-4">
							{PHONE_GROUPS.map((group) => {
								const shown = group.filter((p) => pages.includes(p));
								if (!shown.length) return null;
								return (
									<div
										key={group[0]}
										className="divide-y divide-th-border-dim overflow-hidden rounded-card border border-th-border-dim bg-th-surface"
									>
										{shown.map((p) => (
											<button
												key={p}
												type="button"
												onClick={() => setPage(p)}
												className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-th-surface-hover active:bg-th-surface-active"
											>
												<span className="min-w-0 flex-1">
													<span className="flex items-center gap-2 text-title text-th-text">
														{title(p)}
														{summaries.notice.has(p) && <NoticeDot />}
													</span>
													{summaries.line[p] && (
														<span className="mt-0.5 block truncate text-body text-th-text-muted">
															{summaries.line[p]}
														</span>
													)}
												</span>
												<ScopeTag scope={SCOPE[p]} />
												<ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-faint" />
											</button>
										))}
									</div>
								);
							})}
							<p className="px-1 pt-1 text-body text-th-text-muted">{t("settings.scopeNote")}</p>
						</div>
					)}
				</main>
			</div>
		);
	}

	const current = page ?? "appearance";
	return (
		<div
			ref={root}
			role="dialog"
			aria-modal="true"
			aria-label={t("settings.title")}
			className="fixed inset-0 z-[70] grid grid-cols-[minmax(220px,268px)_minmax(0,1fr)] bg-th-bg animate-modal-in"
		>
			<nav
				aria-label={t("settings.pagesLabel")}
				className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-r border-th-border-dim px-2.5 py-3"
			>
				<div className="flex items-center gap-1 pb-3">
					<IconButton label={t("common.close")} icon={<ChevronLeft />} onClick={onClose} />
					<h1 className="text-heading font-semibold text-th-text">{t("settings.title")}</h1>
				</div>
				{pages.map((p) => {
					const on = p === current;
					return (
						<button
							key={p}
							type="button"
							aria-current={on ? "page" : undefined}
							onClick={() => setPage(p)}
							className={`flex min-h-tap items-center gap-2.5 rounded-control px-3 text-left text-title transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text ${
								on
									? "bg-th-surface-hover font-semibold text-th-text"
									: "text-th-text-secondary hover:bg-th-surface hover:text-th-text"
							}`}
						>
							<span className="min-w-0 truncate">{title(p)}</span>
							{summaries.notice.has(p) && <NoticeDot />}
							<span className="ml-auto shrink-0 text-caption font-normal text-th-text-muted">
								{t(`settings.scope.${SCOPE[p]}`)}
							</span>
						</button>
					);
				})}
				<div className="flex-1" />
				<p className="px-3 pt-3 pb-1 text-caption text-th-text-muted">{t("settings.scopeNote")}</p>
			</nav>
			<main ref={scroller} aria-label={title(current)} className="min-h-0 overflow-y-auto overscroll-contain">
				<div className="max-w-[820px] space-y-6 px-6 py-6 lg:px-10">
					<PageBody page={current} phone={false} />
				</div>
			</main>
		</div>
	);
}
