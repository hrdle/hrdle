import { ArrowLeft, Check, ChevronRight, Clock, Folder, FolderPlus, Home, Search, Star, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileInfo } from "../../../../shared/types";
import { LOCAL_PEER_ID } from "../../../../shared/types";
import { API_BASE, authFetch } from "../../services/api";
import { expandPath, pathCrumbs } from "../../utils/file-places";
import { formatRelativeTime } from "../../utils/format";
import {
	baseName,
	filterPlaces,
	isPathQuery,
	type Place,
	parentOf,
	rememberedRecentRows,
	rememberRecentRows,
	searchParents,
} from "../../utils/new-session-places";
import { toHomeShortPath } from "../../utils/path";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";

function filesUrl(peerId: string, endpoint: string): string {
	return peerId === LOCAL_PEER_ID
		? `${API_BASE}/api/files/${endpoint}`
		: `${API_BASE}/api/peers/${encodeURIComponent(peerId)}/files/${endpoint}`;
}

interface Listing {
	path: string;
	files: FileInfo[];
	parentPath: string | null;
}

/** A folder's folders on the chosen machine, or null when it cannot be opened. */
export async function browseFolder(peerId: string, path?: string): Promise<Listing | null> {
	try {
		const url = filesUrl(peerId, "browse");
		const response = await authFetch(path ? `${url}?path=${encodeURIComponent(path)}` : url);
		if (!response.ok) return null;
		const listing = (await response.json()) as Partial<Listing>;
		return typeof listing.path === "string" ? { path: listing.path, files: listing.files ?? [], parentPath: listing.parentPath ?? null } : null;
	} catch {
		return null;
	}
}

/**
 * Whether the machine says the folder is not there. A refusal is not that:
 * the file routes answer for the home directory only, and a session can be
 * open, and started, outside it.
 */
async function folderGone(peerId: string, path: string): Promise<boolean> {
	try {
		const response = await authFetch(`${filesUrl(peerId, "browse")}?path=${encodeURIComponent(path)}`);
		return response.status === 404;
	} catch {
		return false;
	}
}

/** Makes the folder; the error to show when it could not be made. */
export async function makeFolder(peerId: string, path: string): Promise<string | null> {
	const response = await authFetch(filesUrl(peerId, "mkdir"), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ path }),
	});
	if (response.ok) return null;
	const body = (await response.json().catch(() => ({}))) as { error?: string };
	return body.error || "Failed to create folder";
}

const visible = (listing: Listing | null, dotted = false) =>
	(listing?.files ?? []).filter((f) => dotted || !f.isHidden);

const CAPTION = "px-3 pb-1 pt-3 text-caption font-semibold text-th-text-muted";
const SUGGEST_MAX = 8;

function Row({
	icon,
	title,
	path,
	note,
	selected = false,
	gone = false,
	enters = false,
	spare = false,
	onClick,
}: {
	icon: ReactNode;
	title: string;
	path?: string;
	note?: string;
	selected?: boolean;
	/** The folder was not there when it was chosen. */
	gone?: boolean;
	/** A press goes inside rather than choosing. */
	enters?: boolean;
	/** Only holds a row's room. */
	spare?: boolean;
	onClick?: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={enters ? undefined : selected}
			disabled={gone || spare}
			onClick={onClick}
			data-testid={spare ? undefined : "place-row"}
			className={`flex min-h-[56px] w-full items-center gap-3 rounded-control px-3 py-2 text-left transition-colors hover:bg-th-surface-hover active:bg-th-surface-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text disabled:opacity-45 [&_svg]:h-[18px] [&_svg]:w-[18px] [&_svg]:shrink-0 ${
				selected ? "bg-th-surface-active" : ""
			}`}
		>
			<span className="text-th-text-secondary">{icon}</span>
			<span className="min-w-0 flex-1">
				<span className={`block truncate text-title ${selected ? "font-semibold" : ""}`}>{title}</span>
				{path && <span className="block truncate font-mono text-caption text-th-text-muted">{path}</span>}
			</span>
			{note && <span className="max-w-[45%] shrink-0 truncate text-caption text-th-text-muted">{note}</span>}
			{enters && <ChevronRight aria-hidden="true" className="text-th-text-muted" />}
			{selected && !enters && <Check aria-hidden="true" className="text-th-text" />}
		</button>
	);
}

/**
 * Where a new session starts: one field that filters the rows under it or
 * takes a path, the folders used lately, and a way down from home. A press on
 * a listed folder chooses it; inside the browser the folder being looked at
 * is the choice, as a directory picker's always is.
 */
export function PlacePicker({
	peerId,
	home,
	places,
	recent,
	chosen,
	chosenIsNew,
	onChoose,
	onSearching,
}: {
	peerId: string;
	/** The machine's home directory; null until it answers, or when it does not. */
	home: string | null;
	places: Place[];
	/** Whether the conversation history behind the recent rows has arrived. */
	recent: "loading" | "failed" | "ready";
	chosen: string | null;
	/** The chosen folder is one to be made when the session starts. */
	chosenIsNew: boolean;
	onChoose: (picked: { path: string; create?: boolean } | null) => void;
	/** The field took or gave up the focus: on a short screen the rows get the room. */
	onSearching?: (searching: boolean) => void;
}) {
	const { t, i18n } = useTranslation();
	const [query, setQuery] = useState("");
	const [browsing, setBrowsing] = useState<Listing | null>(null);
	const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);
	const [naming, setNaming] = useState(false);
	const [folderName, setFolderName] = useState("");
	const folderInput = useRef<HTMLInputElement>(null);

	const choosing = useRef(0);
	// Taken off the page (another machine was selected), it takes no answer still on its way.
	useEffect(
		() => () => {
			choosing.current++;
		},
		[],
	);
	const choose = useCallback(
		async (path: string) => {
			const turn = ++choosing.current;
			setError(null);
			onChoose({ path });
			// A folder from the history or a bookmark may have been deleted since.
			if (!(await folderGone(peerId, path)) || turn !== choosing.current) return;
			setGone((prev) => new Set(prev).add(path));
			onChoose(null);
		},
		[peerId, onChoose],
	);

	const enter = useCallback(
		async (path: string) => {
			const turn = ++choosing.current;
			setError(null);
			const listing = await browseFolder(peerId, path);
			if (turn !== choosing.current) return;
			if (!listing) {
				setError(t("session.folderCannotOpen", { path: toHomeShortPath(path) }));
				return;
			}
			setQuery("");
			setNaming(false);
			setBrowsing(listing);
			onChoose({ path: listing.path });
		},
		[peerId, onChoose, t],
	);

	// What a filter also looks through, asked for once a filter is typed.
	const parents = useMemo(() => searchParents(places, home), [places, home]);
	const [children, setChildren] = useState<Map<string, string[]>>(new Map());
	const filtering = query.trim() !== "" && !isPathQuery(query);
	useEffect(() => {
		if (!filtering) return;
		let cancelled = false;
		for (const parent of parents) {
			if (children.has(parent)) continue;
			void browseFolder(peerId, parent).then((listing) => {
				if (cancelled) return;
				setChildren((prev) => new Map(prev).set(parent, visible(listing).map((f) => f.path)));
			});
		}
		return () => {
			cancelled = true;
		};
	}, [filtering, parents, peerId, children]);

	// A typed path: the folder it is in, and the start of a name inside it.
	const typed = useMemo(() => {
		if (!isPathQuery(query) || !home) return null;
		const slash = query.lastIndexOf("/");
		const dir = expandPath(slash >= 0 ? query.slice(0, slash + 1) : query, home, home);
		return { dir, partial: slash >= 0 ? query.slice(slash + 1) : "" };
	}, [query, home]);
	const [typedListing, setTypedListing] = useState<{ dir: string; listing: Listing | null } | null>(null);
	const typedDir = typed?.dir;
	useEffect(() => {
		if (!typedDir) return;
		let cancelled = false;
		const timer = window.setTimeout(async () => {
			const listing = await browseFolder(peerId, typedDir);
			if (!cancelled) setTypedListing({ dir: typedDir, listing });
		}, 150);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [typedDir, peerId]);

	// Nothing is made here: a folder chosen and then given up must leave nothing behind.
	const chooseNew = (parent: string, name: string) => {
		choosing.current++;
		setError(null);
		onChoose({ path: `${parent === "/" ? "" : parent}/${name.trim()}`, create: true });
	};

	// The room the recent rows had last time, kept from the first draw: rows
	// that arrive late would otherwise push the ones under them from under a finger.
	const [kept] = useState(() => (recent === "loading" ? rememberedRecentRows(peerId) : 0));
	const recentRows = places.filter((p) => p.kind === "recent").length;
	useEffect(() => {
		if (recent === "ready") rememberRecentRows(peerId, recentRows);
	}, [recent, recentRows, peerId]);

	useEffect(() => {
		if (naming) folderInput.current?.focus();
	}, [naming]);

	const placeRow = (p: Place) => (
		<Row
			key={p.path}
			icon={p.kind === "recent" ? <Clock /> : p.kind === "bookmark" ? <Star /> : <Folder />}
			title={baseName(p.path)}
			path={toHomeShortPath(p.path)}
			note={
				gone.has(p.path)
					? t("session.folderGone")
					: p.session
						? p.kind === "open"
							? p.session
							: t("session.folderOpenIn", { name: p.session })
						: p.at
							? formatRelativeTime(p.at, t, i18n.language)
							: undefined
			}
			selected={p.path === chosen}
			gone={gone.has(p.path)}
			onClick={() => void choose(p.path)}
		/>
	);
	const group = (kind: Place["kind"], label: string, rows: Place[]) => {
		const mine = rows.filter((p) => p.kind === kind);
		return mine.length > 0 ? (
			<div key={kind}>
				<div className={CAPTION}>{label}</div>
				{mine.map(placeRow)}
			</div>
		) : null;
	};

	let body: ReactNode;
	if (typed) {
		const ready = typedListing?.dir === typed.dir;
		const listing = ready ? typedListing.listing : null;
		const partial = typed.partial.toLowerCase();
		const found = visible(listing, partial.startsWith("."))
			.filter((f) => f.name.toLowerCase().startsWith(partial))
			.slice(0, SUGGEST_MAX);
		const exact = found.some((f) => f.name === typed.partial);
		body = !ready ? (
			<div className="px-3 py-3">
				<Spinner label={t("common.loading")} />
			</div>
		) : !listing ? (
			<div className={CAPTION}>{t("session.folderCannotOpen", { path: toHomeShortPath(typed.dir) })}</div>
		) : (
			<>
				{typed.partial === "" && (
					<Row
						icon={<Folder />}
						title={t("session.folderThis")}
						path={toHomeShortPath(listing.path)}
						selected={listing.path === chosen}
						onClick={() => void choose(listing.path)}
					/>
				)}
				{found.map((f) => (
					<Row
						key={f.path}
						icon={<Folder />}
						title={f.name}
						path={toHomeShortPath(f.path)}
						selected={f.path === chosen}
						onClick={() => {
							setQuery(`${toHomeShortPath(f.path)}/`);
							void choose(f.path);
						}}
					/>
				))}
				{typed.partial !== "" && !exact && (
					<>
						<div className={CAPTION}>
							{t("session.folderNotIn", { name: typed.partial, path: toHomeShortPath(listing.path) })}
						</div>
						<Row
							icon={<FolderPlus />}
							title={t("session.folderCreateNew", { name: typed.partial })}
							path={`${toHomeShortPath(listing.path)}/${typed.partial}`}
							note={t("session.folderMadeAtStart")}
							selected={chosenIsNew && chosen === `${listing.path === "/" ? "" : listing.path}/${typed.partial}`}
							onClick={() => chooseNew(listing.path, typed.partial)}
						/>
					</>
				)}
			</>
		);
	} else if (browsing) {
		const crumbs = pathCrumbs(browsing.path, home);
		const words = filtering ? query.trim().toLowerCase() : "";
		const folders = visible(browsing).filter((f) => f.name.toLowerCase().includes(words));
		const pending = chosenIsNew && chosen && parentOf(chosen) === browsing.path ? chosen : null;
		const nameNewFolder = () => {
			const name = folderName.trim();
			if (!name) return;
			const there = browsing.files.find((f) => f.name === name);
			if (there) void enter(there.path);
			else if (name.includes("/")) setError(t("session.folderNameNoSlash"));
			else chooseNew(browsing.path, name);
			setNaming(false);
			setFolderName("");
		};
		body = (
			<div data-testid="directory-list">
				<div className="flex min-h-tap items-center gap-1 pl-1 pr-3">
					<IconButton
						label={t("session.folderBackToList")}
						icon={<ArrowLeft />}
						onClick={() => {
							setBrowsing(null);
							setNaming(false);
						}}
					/>
					<div className="flex min-w-0 flex-1 items-center overflow-x-auto font-mono text-body">
						{crumbs.map((c, i) => (
							<span key={c.path} className="flex shrink-0 items-center">
								{i > 0 && <ChevronRight aria-hidden="true" className="h-4 w-4 text-th-text-muted" />}
								<button
									type="button"
									onClick={() => void enter(c.path)}
									className={`flex min-h-tap items-center gap-1 rounded-control px-1.5 ${
										i === crumbs.length - 1 ? "font-semibold text-th-text" : "text-th-text-secondary"
									}`}
								>
									{c.isHome && <Home aria-hidden="true" className="h-4 w-4" />}
									{c.label}
								</button>
							</span>
						))}
					</div>
					<Button variant="quiet" icon={<FolderPlus className="h-4 w-4" />} disabled={naming} onClick={() => setNaming(true)}>
						{t("session.newFolder")}
					</Button>
				</div>
				{naming && (
					<form
						className="flex items-center gap-2 px-3 pb-2"
						onSubmit={(e) => {
							e.preventDefault();
							nameNewFolder();
						}}
					>
						<input
							ref={folderInput}
							data-kb-beside
							value={folderName}
							onChange={(e) => setFolderName(e.target.value)}
							onKeyDown={(e) => {
								if (e.key !== "Escape") return;
								e.stopPropagation();
								setNaming(false);
								setFolderName("");
							}}
							placeholder={t("session.folderName")}
							autoCapitalize="off"
							autoCorrect="off"
							autoComplete="off"
							spellCheck={false}
							className="min-h-tap min-w-0 flex-1 rounded-control border border-th-border bg-th-bg px-3 text-body text-th-text placeholder-th-text-muted focus:border-th-text-muted focus:outline-none"
						/>
						<Button type="submit" variant="secondary" disabled={!folderName.trim()}>
							{t("session.folderChooseNew")}
						</Button>
						<IconButton
							label={t("common.cancel")}
							icon={<X />}
							onClick={() => {
								setNaming(false);
								setFolderName("");
							}}
						/>
					</form>
				)}
				{pending && (
					<Row
						icon={<FolderPlus />}
						title={baseName(pending)}
						note={t("session.folderMadeAtStart")}
						selected
						onClick={() => onChoose({ path: browsing.path })}
					/>
				)}
				{folders.map((f) => (
					<Row key={f.path} icon={<Folder />} title={f.name} enters onClick={() => void enter(f.path)} />
				))}
				{folders.length === 0 && !pending && <div className="px-3 py-3 text-body text-th-text-muted">{t("session.noSubdirectories")}</div>}
			</div>
		);
	} else {
		const rows = filterPlaces(places, children, query);
		const siblings = new Map<string, Place[]>();
		for (const p of rows.filter((r) => r.kind === "sibling")) {
			const parent = parentOf(p.path) ?? "/";
			siblings.set(parent, [...(siblings.get(parent) ?? []), p]);
		}
		body = (
			<>
				{(() => {
					const mine = rows.filter((p) => p.kind === "recent");
					// Rows of the same make as the real ones, so the room kept is theirs to the pixel.
					const spare = filtering ? 0 : Math.max(0, kept - mine.length);
					if (mine.length === 0 && spare === 0 && recent !== "failed") return null;
					return (
						<div data-testid="recent-places">
							<div className={`${CAPTION} ${recent === "ready" && mine.length === 0 ? "invisible" : ""}`}>
								{recent === "failed" && !filtering ? t("session.recentFailed") : t("session.recentFolders")}
							</div>
							{mine.map(placeRow)}
							{Array.from({ length: spare }, (_, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders
								<div key={i} aria-hidden="true" className={i === 0 && recent === "loading" ? "relative" : "invisible"}>
									<div className="invisible">
										<Row icon={<Clock />} title="-" path="-" spare />
									</div>
									{i === 0 && recent === "loading" && (
										<div className="absolute inset-0 flex items-center px-3">
											<Spinner label={t("session.recentLoading")} />
										</div>
									)}
								</div>
							))}
						</div>
					);
				})()}
				{group("open", t("session.openFolders"), rows)}
				{group("bookmark", t("files.jumpBookmarks"), rows)}
				{[...siblings].map(([parent, list]) => (
					<div key={parent}>
						<div className={CAPTION}>{t("session.foldersIn", { path: toHomeShortPath(parent) })}</div>
						{list.map(placeRow)}
					</div>
				))}
				{filtering && rows.length === 0 && (
					<div className="px-3 py-3 text-body text-th-text-muted">{t("session.noFolderMatches")}</div>
				)}
				{!filtering && home && (
					<>
						<div className={CAPTION}>{t("session.browseFolders")}</div>
						<div className="flex flex-wrap gap-2 px-3 pb-1">
							{parents.slice(0, 4).map((path) => (
								<button
									key={path}
									type="button"
									onClick={() => void enter(path)}
									data-testid="browse-chip"
									className="flex min-h-tap max-w-full items-center gap-1.5 rounded-control border border-th-border px-3 font-mono text-body text-th-text hover:bg-th-surface-hover active:bg-th-surface-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
								>
									{path === home ? (
										<Home aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-secondary" />
									) : (
										<Folder aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-secondary" />
									)}
									<span className="truncate">{toHomeShortPath(path)}</span>
									<ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-muted" />
								</button>
							))}
						</div>
					</>
				)}
			</>
		);
	}

	return (
		<div className="min-w-0 flex-1">
			{/* Stays while the rows scroll under it; the strip above it covers the rows passing the sheet's own padding. */}
			<label className="sticky top-0 z-10 flex h-12 items-center gap-2 rounded-control border border-th-border bg-th-bg pl-3 shadow-[0_-8px_0_0_var(--color-surface)] focus-within:border-th-text-muted">
				<Search aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-th-text-muted" />
				<input
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						setError(null);
					}}
					placeholder={t("session.placeField")}
					aria-label={t("session.placeFieldLabel")}
					data-testid="place-field"
					data-kb-beside
					onFocus={() => onSearching?.(true)}
					onBlur={() => onSearching?.(false)}
					autoCapitalize="off"
					autoCorrect="off"
					autoComplete="off"
					spellCheck={false}
					enterKeyHint="search"
					className="min-w-0 flex-1 bg-transparent text-title text-th-text outline-none placeholder:text-th-text-muted"
				/>
				{query ? (
					<IconButton label={t("common.clear")} icon={<X />} onClick={() => setQuery("")} />
				) : (
					<span className="w-3" />
				)}
			</label>
			{error && (
				<div role="alert" className="px-3 pt-2 text-caption text-danger">
					{error}
				</div>
			)}
			<div className="-mx-3" data-testid="place-list">
				{body}
			</div>
		</div>
	);
}
