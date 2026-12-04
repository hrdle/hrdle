import { ChevronLeft, ChevronRight, ExternalLink, LayoutGrid, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SpaceSummary } from "../../../../shared/types";
import { API_BASE, authFetch } from "../../services/api";
import { formatRelativeTime } from "../../utils/format";
import { OPEN_SPACES_EVENT, type OpenSpacesDetail, spaceUrl } from "../../utils/spaces";

/**
 * A space's own permissions inside the app. Without `allow-same-origin` the
 * page gets an opaque origin, the same isolation the server's CSP gives it
 * when opened on its own: it cannot read the app's storage or session.
 */
const FRAME_SANDBOX = "allow-scripts allow-forms allow-popups allow-modals allow-downloads";

const iconButton =
	"inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-th-text-muted transition-colors hover:bg-th-tint/[0.06] hover:text-th-text-soft";

function useSpaces(open: boolean) {
	const [spaces, setSpaces] = useState<SpaceSummary[] | null>(null);
	const [failed, setFailed] = useState(false);

	const reload = useCallback(async () => {
		try {
			const res = await authFetch(`${API_BASE}/api/main/spaces`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { spaces: SpaceSummary[] };
			setSpaces(data.spaces);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, []);

	useEffect(() => {
		if (open) void reload();
	}, [open, reload]);

	return { spaces, failed, reload };
}

function SpaceList({
	spaces,
	failed,
	onOpen,
	onClose,
}: {
	spaces: SpaceSummary[] | null;
	failed: boolean;
	onOpen: (name: string) => void;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	return (
		<>
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-th-tint/[0.06] px-4 py-2">
				<h1 className="inline-flex items-center gap-2 text-sm font-medium text-th-text">
					<LayoutGrid className="h-4 w-4 text-th-text-muted" />
					{t("spaces.title")}
				</h1>
				<button type="button" onClick={onClose} aria-label={t("common.close")} className={iconButton}>
					<X className="h-5 w-5" />
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				<div className="mx-auto w-full max-w-2xl px-4 py-4">
					{failed && spaces === null && (
						<p className="px-1 py-6 text-sm text-th-text-muted">{t("spaces.loadFailed")}</p>
					)}
					{spaces?.length === 0 && (
						<div className="space-y-2 px-1 py-6">
							<p className="text-sm text-th-text">{t("spaces.emptyTitle")}</p>
							<p className="text-sm leading-relaxed text-th-text-muted">{t("spaces.emptyHint")}</p>
						</div>
					)}
					{spaces && spaces.length > 0 && (
						<ul className="divide-y divide-th-border overflow-hidden rounded-xl border border-th-border-dim bg-th-surface">
							{spaces.map((space) => (
								<li key={space.name}>
									<button
										type="button"
										onClick={() => onOpen(space.name)}
										className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-th-tint/[0.04] active:bg-th-tint/[0.06]"
									>
										<div className="min-w-0 flex-1">
											<div className="truncate text-[15px] text-th-text">{space.title}</div>
											{space.description && (
												<p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-th-text-muted">
													{space.description}
												</p>
											)}
											<p className="mt-1 text-[11px] text-th-text-faint">
												{t("spaces.updated", {
													when: formatRelativeTime(space.updatedAt, t, i18n.language),
												})}
											</p>
										</div>
										<ChevronRight className="h-4 w-4 shrink-0 text-th-text-faint" />
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			</div>
		</>
	);
}

function SpaceView({
	space,
	onBack,
}: {
	space: { name: string; title: string };
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const [nonce, setNonce] = useState(0);
	const url = spaceUrl(space.name);
	// An iframe's `color-scheme` is what `prefers-color-scheme` answers inside it,
	// so a space follows the app's theme rather than the device's.
	const scheme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
	return (
		<>
			<div className="flex shrink-0 items-center gap-1 border-b border-th-tint/[0.06] px-2 py-1">
				<button type="button" onClick={onBack} aria-label={t("spaces.back")} className={iconButton}>
					<ChevronLeft className="h-5 w-5" />
				</button>
				<h1 className="min-w-0 flex-1 truncate text-sm font-medium text-th-text">{space.title}</h1>
				<button
					type="button"
					onClick={() => setNonce((n) => n + 1)}
					aria-label={t("spaces.reload")}
					title={t("spaces.reload")}
					className={iconButton}
				>
					<RefreshCw className="h-[18px] w-[18px]" />
				</button>
				<a
					href={url}
					target="_blank"
					rel="noopener noreferrer"
					aria-label={t("spaces.openInTab")}
					title={t("spaces.openInTab")}
					className={iconButton}
				>
					<ExternalLink className="h-[18px] w-[18px]" />
				</a>
			</div>
			<iframe
				key={nonce}
				src={url}
				title={space.title}
				sandbox={FRAME_SANDBOX}
				style={{ colorScheme: scheme }}
				className="min-h-0 w-full flex-1 border-0 bg-th-bg"
			/>
		</>
	);
}

/**
 * The main's spaces: a list of its own page, and a space opened over the app
 * with a way back. Opened from the session bars and from a space link in the
 * chat, so it lives above every layout rather than in one of them.
 */
export function SpacesOverlay() {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [current, setCurrent] = useState<string | null>(null);
	const { spaces, failed, reload } = useSpaces(open);

	useEffect(() => {
		const onOpen = (e: Event) => {
			const detail = (e as CustomEvent<OpenSpacesDetail>).detail;
			setCurrent(detail?.name ?? null);
			setOpen(true);
		};
		window.addEventListener(OPEN_SPACES_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_SPACES_EVENT, onOpen);
	}, []);

	const close = useCallback(() => {
		setOpen(false);
		setCurrent(null);
	}, []);

	const back = useCallback(() => {
		setCurrent(null);
		void reload();
	}, [reload]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			if (current) back();
			else close();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [open, current, back, close]);

	if (!open) return null;

	const shown = current
		? (spaces?.find((s) => s.name === current) ?? { name: current, title: current })
		: null;

	return (
		<div
			className="fixed inset-0 z-[70] flex flex-col bg-th-bg animate-modal-in"
			role="dialog"
			aria-label={t("spaces.title")}
		>
			{shown ? (
				<SpaceView space={shown} onBack={back} />
			) : (
				<SpaceList spaces={spaces} failed={failed} onOpen={setCurrent} onClose={close} />
			)}
		</div>
	);
}
