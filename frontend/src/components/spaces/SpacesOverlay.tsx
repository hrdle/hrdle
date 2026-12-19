import { SpaceThumbnail } from "./SpacePreviewCard";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
	GripVertical,
	LayoutGrid,
	MoreHorizontal,
	PanelLeftClose,
	RefreshCw,
	Wrench,
	X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MainSettingsResponse, SpaceSummary, SpacesResponse } from "../../../../shared/types";
import { refreshMainSettings, useMainSettings } from "../../hooks/useMainSettings";
import { API_BASE, authFetch } from "../../services/api";
import { coverPanes } from "../../services/mux-connection";
import { formatRelativeTime } from "../../utils/format";
import { createLayerHistory, type LayerHistory } from "../../utils/layer-history";
import { requestMainChatInsert, requestOpenMain } from "../../utils/main-open";
import {
	mainApiPath,
	OPEN_SPACES_EVENT,
	type OpenSpacesDetail,
	remotePeerId,
	requestOpenSpaces,
	spacesApiPath,
} from "../../utils/spaces";

/** A space and the server it is on: a peer's main has spaces of its own. */
interface SpaceRef {
	name: string;
	title: string;
	peerId?: string;
}

/**
 * A space's own permissions inside the app. Without `allow-same-origin` the
 * page gets an opaque origin, the same isolation the server's CSP gives it
 * when opened on its own: it cannot read the app's storage or session.
 */
// `allow-same-origin` keeps the space's own origin - the spaces port, not the
// app's - which its fetch calls need to carry their login.
const FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads";

/** Where to frame a space. Asked for on every open: the URL may hold a ticket that is good once. */
function useSpaceUrl(
	name: string,
	peerId: string | undefined,
	nonce: number,
): { url: string | null; page: string | null; failed: boolean } {
	const [state, setState] = useState<{ url: string | null; page: string | null; failed: boolean }>({
		url: null,
		page: null,
		failed: false,
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the reload request itself.
	useEffect(() => {
		let cancelled = false;
		setState((s) => ({ ...s, url: null, failed: false }));
		authFetch(`${API_BASE}${spacesApiPath(peerId)}/${encodeURIComponent(name)}/open`)
			.then((res) => (res.ok ? (res.json() as Promise<{ url: string; page: string }>) : Promise.reject(res.status)))
			.then((r) => !cancelled && setState({ url: r.url, page: r.page, failed: false }))
			.catch(() => !cancelled && setState({ url: null, page: null, failed: true }));
		return () => {
			cancelled = true;
		};
	}, [name, peerId, nonce]);
	return state;
}

const iconButton =
	"inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-th-text-muted transition-colors hover:bg-th-tint/[0.06] hover:text-th-text-soft";

function useSpaces(open: boolean, peerId: string | undefined) {
	const [data, setData] = useState<SpacesResponse | null>(null);
	const [failed, setFailed] = useState(false);

	const call = useCallback(async (path: string, init?: RequestInit) => {
		try {
			const res = await authFetch(`${API_BASE}${spacesApiPath(peerId)}${path}`, init);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setData((await res.json()) as SpacesResponse);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, [peerId]);

	// Another server's list is not this one's, even for a moment.
	// biome-ignore lint/correctness/useExhaustiveDependencies: peerId is what changed.
	useEffect(() => {
		setData(null);
		setFailed(false);
	}, [peerId]);

	const reload = useCallback(() => call(""), [call]);

	useEffect(() => {
		if (open) void reload();
	}, [open, reload]);

	const reorder = useCallback(
		(names: string[]) => {
			// Shown at once: waiting on the server would drop the row back where
			// the finger lifted it from before it jumps to where it was put.
			setData((cur) => {
				if (!cur) return cur;
				const byName = new Map(cur.spaces.map((s) => [s.name, s]));
				return { ...cur, spaces: names.flatMap((n) => byName.get(n) ?? []) };
			});
			return call("/order", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ names }),
			});
		},
		[call],
	);

	const setHidden = useCallback(
		(name: string, hidden: boolean) =>
			call(`/${encodeURIComponent(name)}/hidden`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ hidden }),
			}),
		[call],
	);

	const remove = useCallback((name: string) => call(`/${encodeURIComponent(name)}`, { method: "DELETE" }), [call]);

	return { data, failed, reload, reorder, setHidden, remove };
}

function SpaceRow({
	space,
	peerId,
	sortable,
	onOpen,
	onMenu,
}: {
	space: SpaceSummary;
	peerId?: string;
	sortable: boolean;
	onOpen: (name: string) => void;
	onMenu: (space: SpaceSummary) => void;
}) {
	const { t, i18n } = useTranslation();
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: space.name,
		disabled: !sortable,
	});
	return (
		<li
			ref={setNodeRef}
			style={{
				transform: CSS.Transform.toString(transform),
				transition,
				opacity: isDragging ? 0.6 : 1,
				zIndex: isDragging ? 10 : undefined,
				position: "relative",
			}}
			className={`flex items-stretch rounded-control ${isDragging ? "bg-th-surface-active" : ""}`}
		>
			{sortable && (
				<button
					type="button"
					aria-label={t("spaces.reorder")}
					className="flex w-8 shrink-0 touch-none items-center justify-center text-th-text-faint hover:text-th-text-secondary cursor-grab active:cursor-grabbing"
					{...attributes}
					{...listeners}
				>
					<GripVertical className="h-4 w-4" />
				</button>
			)}
			<button
				type="button"
				onClick={() => onOpen(space.name)}
				className={`flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-control py-2 text-left transition-colors hover:bg-th-surface-hover active:bg-th-surface-active ${sortable ? "" : "pl-3"}`}
			>
				<span className="flex h-10 w-[58px] shrink-0 items-center justify-center overflow-hidden rounded-[7px] border border-th-border bg-th-surface">
					{space.screenshotAt ? (
						<SpaceThumbnail space={space} peerId={peerId} className="h-full w-full object-cover object-top" />
					) : (
						<LayoutGrid className="h-4 w-4 text-th-text-faint" aria-hidden="true" />
					)}
				</span>
				<span className="min-w-0 flex-1">
					<span className="block truncate font-semibold text-[15px] text-th-text">{space.title}</span>
					<span className="flex items-baseline gap-1.5 text-[12.5px] text-th-text-muted">
						{space.description && <span className="min-w-0 truncate">{space.description}</span>}
						<span
							className="shrink-0 font-mono text-[11.5px] text-th-text-faint"
							title={t("spaces.updated", { when: formatRelativeTime(space.updatedAt, t, i18n.language) })}
						>
							{formatRelativeTime(space.updatedAt, t, i18n.language)}
						</span>
					</span>
				</span>
			</button>
			<button
				type="button"
				onClick={() => onMenu(space)}
				aria-label={t("spaces.more", { title: space.title })}
				className="flex w-11 shrink-0 items-center justify-center rounded-control text-th-text-muted transition-colors hover:text-th-text-soft"
			>
				<MoreHorizontal className="h-5 w-5" />
			</button>
		</li>
	);
}

function SpaceMenu({
	space,
	hidden,
	onFix,
	onSetHidden,
	onDelete,
	onClose,
}: {
	space: SpaceSummary;
	hidden: boolean;
	onFix: () => void;
	onSetHidden: (hidden: boolean) => void;
	onDelete: () => void;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const [confirmDelete, setConfirmDelete] = useState(false);
	const row = "flex min-h-12 w-full items-center px-4 text-left text-sm transition-colors hover:bg-th-tint/[0.06]";
	const item = `${row} text-th-text`;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: a tap on the backdrop closes the sheet; the keyboard closes it with Escape and the cancel item
		<div
			className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--color-overlay)] sm:items-center"
			onClick={onClose}
			onKeyDown={(e) => e.key === "Escape" && onClose()}
			role="presentation"
		>
			<div
				className="w-full max-w-sm overflow-hidden rounded-t-2xl bg-th-surface pb-[env(safe-area-inset-bottom)] shadow-xl sm:mx-4 sm:rounded-2xl"
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => e.stopPropagation()}
				role="menu"
			>
				<div className="truncate border-b border-th-border px-4 py-3 text-xs text-th-text-muted">{space.title}</div>
				{confirmDelete ? (
					<div className="space-y-3 px-4 py-4">
						<p className="text-sm text-th-text">{t("spaces.deleteConfirm", { title: space.title })}</p>
						<div className="flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setConfirmDelete(false)}
								className="min-h-10 rounded-md px-4 text-sm text-th-text-muted hover:text-th-text-soft"
							>
								{t("common.cancel")}
							</button>
							<button
								type="button"
								onClick={onDelete}
								className="min-h-10 rounded-md bg-red-600 px-4 text-sm font-medium text-white"
							>
								{t("spaces.delete")}
							</button>
						</div>
					</div>
				) : (
					<>
						<button type="button" role="menuitem" className={item} onClick={onFix}>
							{t("spaces.fix")}
						</button>
						<button type="button" role="menuitem" className={item} onClick={() => onSetHidden(!hidden)}>
							{hidden ? t("spaces.restore") : t("spaces.hide")}
						</button>
						<button
							type="button"
							role="menuitem"
							className={`${row} text-red-400 light:text-red-700`}
							onClick={() => setConfirmDelete(true)}
						>
							{t("spaces.delete")}
						</button>
						<button
							type="button"
							className={`${item} border-t border-th-border text-th-text-secondary`}
							onClick={onClose}
						>
							{t("main.cancel")}
						</button>
					</>
				)}
			</div>
		</div>
	);
}

function SpaceList({
	data,
	peerId,
	failed,
	onOpen,
	onClose,
	closeIcon = "close",
	onReorder,
	onMenu,
}: {
	data: SpacesResponse | null;
	peerId?: string;
	failed: boolean;
	onOpen: (name: string) => void;
	onClose?: () => void;
	closeIcon?: "close" | "collapse";
	onReorder: (names: string[]) => void;
	onMenu: (space: SpaceSummary, hidden: boolean) => void;
}) {
	const { t } = useTranslation();
	const [showHidden, setShowHidden] = useState(false);
	const spaces = data?.spaces ?? null;
	const hidden = data?.hidden ?? [];

	const onDragEnd = (e: DragEndEvent) => {
		if (!spaces || !e.over || e.active.id === e.over.id) return;
		const names = spaces.map((s) => s.name);
		const from = names.indexOf(String(e.active.id));
		const to = names.indexOf(String(e.over.id));
		if (from < 0 || to < 0) return;
		onReorder(arrayMove(names, from, to));
	};

	return (
		<>
			<div className="flex shrink-0 items-center justify-between gap-2 py-2 pr-1.5 pl-4">
				<h1 className="font-bold text-[20px] text-th-text">{t("spaces.title")}</h1>
				{onClose && (
					<button type="button" onClick={onClose} aria-label={t("spaces.closeMenu")} title={t("spaces.closeMenu")} className={iconButton}>
						{closeIcon === "collapse" ? <PanelLeftClose className="h-5 w-5" /> : <X className="h-5 w-5" />}
					</button>
				)}
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				<div className="w-full space-y-3 px-2 pb-3">
					{failed && data === null && (
						<p className="px-1 py-6 text-sm text-th-text-muted">{t("spaces.loadFailed")}</p>
					)}
					{spaces?.length === 0 && (
						<div className="space-y-2 px-1 py-6">
							<p className="text-sm text-th-text">{t("spaces.emptyTitle")}</p>
							<p className="text-sm leading-relaxed text-th-text-muted">{t("spaces.emptyHint")}</p>
						</div>
					)}
					{spaces && spaces.length > 0 && (
						<DndContext collisionDetection={closestCenter} onDragEnd={onDragEnd}>
							<SortableContext items={spaces.map((s) => s.name)} strategy={verticalListSortingStrategy}>
								<ul className="space-y-0.5">
									{spaces.map((space) => (
										<SpaceRow
											key={space.name}
											space={space}
											peerId={peerId}
											sortable={spaces.length > 1}
											onOpen={onOpen}
											onMenu={(s) => onMenu(s, false)}
										/>
									))}
								</ul>
							</SortableContext>
						</DndContext>
					)}
					{hidden.length > 0 && (
						<section className="space-y-1.5 border-th-border border-t pt-2">
							<button
								type="button"
								onClick={() => setShowHidden((v) => !v)}
								aria-expanded={showHidden}
								className="inline-flex min-h-tap items-center gap-1 px-1 text-[13.5px] text-th-text-muted hover:text-th-text-soft"
							>
								{showHidden ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
								{t("spaces.past", { count: hidden.length })}
							</button>
							{showHidden && (
								<ul className="space-y-0.5 opacity-80">
									{hidden.map((space) => (
										<SpaceRow
											key={space.name}
											space={space}
											peerId={peerId}
											sortable={false}
											onOpen={onOpen}
											onMenu={(s) => onMenu(s, true)}
										/>
									))}
								</ul>
							)}
						</section>
					)}
				</div>
			</div>
		</>
	);
}

function SpaceView({
	space,
	onBack,
	onFix,
}: {
	space: SpaceRef;
	onBack: () => void;
	onFix?: () => void;
}) {
	const { t } = useTranslation();
	const [nonce, setNonce] = useState(0);
	const { url, page, failed } = useSpaceUrl(space.name, space.peerId, nonce);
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
				{onFix && (
					<button
						type="button"
						onClick={onFix}
						className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-th-text-secondary transition-colors hover:bg-th-tint/[0.06] hover:text-th-text"
					>
						<Wrench className="h-4 w-4" />
						{t("spaces.fix")}
					</button>
				)}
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
					href={page ?? undefined}
					target="_blank"
					rel="noopener noreferrer"
					aria-label={t("spaces.openInTab")}
					title={t("spaces.openInTab")}
					className={iconButton}
				>
					<ExternalLink className="h-[18px] w-[18px]" />
				</a>
			</div>
			{url ? (
				<iframe
					key={nonce}
					src={url}
					title={space.title}
					sandbox={FRAME_SANDBOX}
					style={{ colorScheme: scheme }}
					className="min-h-0 w-full flex-1 border-0 bg-th-bg"
				/>
			) : (
				<div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-th-text-muted">
					{failed ? t("spaces.openFailed") : null}
				</div>
			)}
		</>
	);
}

/** The workspace of a peer's main, when it has one switched on. */
async function fetchPeerMainId(peerId: string): Promise<string | undefined> {
	try {
		const res = await authFetch(`${API_BASE}${mainApiPath(peerId)}`);
		if (!res.ok) return undefined;
		const settings = (await res.json()) as MainSettingsResponse;
		return settings.available && settings.enabled ? settings.workspaceId : undefined;
	} catch {
		return undefined;
	}
}

/** Asking the main to fix a space: the main of the server the space is on. */
function useAskToFix(peerId: string | undefined, onBefore?: () => void) {
	const { t } = useTranslation();
	const { settings } = useMainSettings();
	const localId = settings?.available && settings.enabled ? settings.workspaceId : undefined;
	const [peerMainId, setPeerMainId] = useState<string | undefined>(undefined);
	useEffect(() => {
		setPeerMainId(undefined);
		if (!peerId) return;
		let live = true;
		void fetchPeerMainId(peerId).then((id) => live && setPeerMainId(id));
		return () => {
			live = false;
		};
	}, [peerId]);
	const ask = useCallback(
		async (space: { name: string; title: string }) => {
			let id: string | undefined;
			if (peerId) {
				id = await fetchPeerMainId(peerId);
			} else {
				const fresh = await refreshMainSettings();
				id = fresh?.available && fresh.enabled ? fresh.workspaceId : undefined;
			}
			if (!id) return;
			onBefore?.();
			requestOpenMain(id, peerId);
			requestMainChatInsert(id, t("spaces.fixPrompt", { title: space.title, name: space.name }), peerId);
		},
		[onBefore, peerId, t],
	);
	return (peerId ? peerMainId : localId) ? ask : undefined;
}

/**
 * The main's spaces as a menu: the list, reordering, and each space's own
 * menu. The phone shows it as a side menu over the chat, a wider screen keeps
 * it open beside the main's chat; both open a space through the overlay.
 */
export function SpacesMenu({
	peerId: peerIdProp,
	onClose,
	closeIcon,
}: {
	/** The peer whose main this is; unset is this server. */
	peerId?: string;
	onClose?: () => void;
	closeIcon?: "close" | "collapse";
}) {
	const peerId = remotePeerId(peerIdProp);
	const [menu, setMenu] = useState<{ space: SpaceSummary; hidden: boolean } | null>(null);
	const { data, failed, reload, reorder, setHidden, remove } = useSpaces(true, peerId);
	const closeAll = useCallback(() => {
		setMenu(null);
		onClose?.();
	}, [onClose]);
	const askToFix = useAskToFix(peerId, closeAll);

	// The list is read when it opens; a space the main has just made, or one
	// put back from past spaces elsewhere, shows on the next look.
	useEffect(() => {
		const onFocus = () => void reload();
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [reload]);

	return (
		<>
			<SpaceList
				data={data}
				peerId={peerId}
				failed={failed}
				onOpen={(name) => requestOpenSpaces(name, peerId)}
				onClose={onClose}
				closeIcon={closeIcon}
				onReorder={(names) => void reorder(names)}
				onMenu={(space, hidden) => setMenu({ space, hidden })}
			/>
			{menu && (
				<SpaceMenu
					space={menu.space}
					hidden={menu.hidden}
					onFix={() => void askToFix?.(menu.space)}
					onSetHidden={(hidden) => {
						const name = menu.space.name;
						setMenu(null);
						void setHidden(name, hidden);
					}}
					onDelete={() => {
						const name = menu.space.name;
						setMenu(null);
						void remove(name);
					}}
					onClose={() => setMenu(null)}
				/>
			)}
		</>
	);
}

/**
 * Above every layout: the phone's side menu of spaces, and a space opened
 * over the app. Back from a space returns to where it was opened from - the
 * side menu when it came from there, otherwise the screen underneath.
 */
export function SpacesOverlay() {
	const { t } = useTranslation();
	// The drawer holds the peer it lists, `null` when closed and `{}` for this server.
	const [drawerOf, setDrawerOf] = useState<{ peerId?: string } | null>(null);
	const drawer = drawerOf !== null;
	const [current, setCurrent] = useState<SpaceRef | null>(null);
	const close = useCallback(() => {
		setDrawerOf(null);
		setCurrent(null);
	}, []);
	const askToFix = useAskToFix(current?.peerId, close);

	useEffect(() => {
		const onOpen = (e: Event) => {
			const detail = (e as CustomEvent<OpenSpacesDetail>).detail;
			const peerId = remotePeerId(detail?.peerId);
			if (detail?.name) setCurrent({ name: detail.name, title: detail.name, peerId });
			else setDrawerOf({ peerId });
		};
		window.addEventListener(OPEN_SPACES_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_SPACES_EVENT, onOpen);
	}, []);

	// The title is the space's own once the list has it.
	useEffect(() => {
		if (!current || current.title !== current.name) return;
		let live = true;
		authFetch(`${API_BASE}${spacesApiPath(current.peerId)}`)
			.then((res) => (res.ok ? (res.json() as Promise<SpacesResponse>) : null))
			.then((data) => {
				const found = data && [...data.spaces, ...data.hidden].find((s) => s.name === current.name);
				if (live && found)
					setCurrent((cur) =>
						cur?.name === found.name && cur.peerId === current.peerId ? { ...cur, title: found.title } : cur,
					);
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [current]);

	const layersRef = useRef<LayerHistory | null>(null);
	layersRef.current ??= createLayerHistory(() =>
		window.history.pushState({ spaces: true }, "", window.location.href),
	);
	const openRef = useRef({ drawer, current });
	openRef.current = { drawer, current };

	useEffect(() => {
		layersRef.current?.sync((drawer ? 1 : 0) + (current ? 1 : 0));
	}, [drawer, current]);

	// Capture phase, and registered once with the app, so it runs before the
	// layout's handler and any file viewer's (registered when one opens),
	// which would otherwise act on the screen under the layer.
	useEffect(() => {
		const onPop = (e: PopStateEvent) => {
			if (!layersRef.current?.pop()) return;
			e.stopImmediatePropagation();
			if (openRef.current.current) setCurrent(null);
			else setDrawerOf(null);
		};
		window.addEventListener("popstate", onPop, true);
		return () => window.removeEventListener("popstate", onPop, true);
	}, []);

	useEffect(() => {
		if (!drawer && !current) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			if (current) setCurrent(null);
			else setDrawerOf(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [drawer, current]);

	const onTop = !!drawer || !!current;
	useEffect(() => (onTop ? coverPanes() : undefined), [onTop]);

	if (!drawer && !current) return null;

	return (
		<div className="fixed inset-0 z-[70]" role="dialog" aria-label={t("spaces.title")}>
			{current ? (
				<div className="flex h-full flex-col bg-th-bg animate-modal-in">
					<SpaceView
						space={current}
						onBack={() => setCurrent(null)}
						onFix={askToFix ? () => void askToFix(current) : undefined}
					/>
				</div>
			) : (
				<>
					{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the backdrop is a pointer target; Escape closes from the keyboard */}
					<div className="absolute inset-0 bg-[var(--color-overlay)] animate-backdrop-in" onClick={close} />
					<div className="absolute inset-y-0 left-0 flex w-[85vw] max-w-sm flex-col border-r border-th-border bg-th-bg shadow-2xl animate-drawer-in">
						<SpacesMenu peerId={drawerOf?.peerId} onClose={close} />
					</div>
				</>
			)}
		</div>
	);
}
