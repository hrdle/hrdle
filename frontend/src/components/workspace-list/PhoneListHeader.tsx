import {
	ArrowLeft,
	BarChart3,
	ChevronLeft,
	LayoutGrid,
	MoreHorizontal,
	Plus,
	Rows3,
	Search,
	Settings,
	SlidersHorizontal,
	X,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useBackCloses } from "../../hooks/useBackCloses";
import { useTranslation } from "react-i18next";
import { FilesPopover } from "../files/FilesPopover";
import { ICON_BUTTON_CLASS, IconButton } from "../ui/IconButton";
import { MenuItem } from "../ui/MenuItem";
import { Segmented } from "../ui/Segmented";

export type ListTab = "sessions" | "history";

interface PhoneListHeaderProps {
	tab: ListTab;
	onTab: (tab: ListTab) => void;
	board: boolean;
	onBoard: (on: boolean) => void;
	/** The search of the tab on screen. Leaving the search empties it. */
	query: string;
	onQuery: (query: string) => void;
	searchPlaceholder: string;
	/** Left out where the history draws its filters beside the list. */
	onFilters?: () => void;
	filterCount?: number;
	onBack?: () => void;
	onSettings?: () => void;
	onDashboard?: () => void;
	onCreate: () => void;
}

/** While the search is open, the device's back leaves the search and not the list. */
function BackEndsSearch({ onEnd }: { onEnd: () => void }) {
	useBackCloses(onEnd);
	return null;
}

/**
 * The list's header on a phone: one line, every button 44 wide. Five buttons
 * and the tabs leave a few pixels of a 360px screen, so a narrower header
 * moves the view switch (the filters, on the history tab) into the menu, and
 * a narrower one still moves the create button there too. The widths are the
 * header's own, in rem, because the buttons grow with the UI scale.
 */
export function PhoneListHeader({
	tab,
	onTab,
	board,
	onBoard,
	query,
	onQuery,
	searchPlaceholder,
	onFilters,
	filterCount = 0,
	onBack,
	onSettings,
	onDashboard,
	onCreate,
}: PhoneListHeaderProps) {
	const { t } = useTranslation();
	const [searching, setSearching] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const closeMenu = useCallback(() => setMenuOpen(false), []);
	const field = useRef<HTMLInputElement>(null);
	const endSearch = () => {
		onQuery("");
		setSearching(false);
	};
	const sessions = tab === "sessions";

	const shell =
		"@container shrink-0 sticky top-0 z-10 border-b border-th-tint/[0.06] bg-th-bg/80 px-0.5 py-1.5 backdrop-blur-xl";

	if (searching) {
		return (
			<div className={shell} data-list-header="search">
				<BackEndsSearch onEnd={endSearch} />
				<div className="flex items-center">
					<IconButton
						label={t("common.endSearch")}
						icon={<ArrowLeft />}
						onClick={endSearch}
					/>
					<div className="relative mr-1 min-w-0 flex-1">
						<Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-th-text-muted" />
						<input
							// biome-ignore lint/a11y/noAutofocus: mounted by the person's own tap on the search button
							autoFocus
							ref={field}
							type="text"
							value={query}
							onChange={(e) => onQuery(e.target.value)}
							onKeyDown={(e) => {
								// While a word is being converted, Escape is the conversion's own.
								if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
								e.stopPropagation();
								endSearch();
							}}
							placeholder={searchPlaceholder}
							aria-label={searchPlaceholder}
							className="min-h-tap w-full rounded-full border border-th-border bg-th-surface pl-10 pr-11 text-body text-th-text placeholder:text-th-text-muted focus:border-th-text-muted focus:outline-none"
						/>
						{query && (
							<IconButton
								label={t("common.clear")}
								icon={<X />}
								// The field keeps the focus, and with it the keyboard: the text is cleared to be typed again.
								onPointerDown={(e) => e.preventDefault()}
								onClick={() => {
									onQuery("");
									field.current?.focus();
								}}
								className="absolute right-0 top-1/2 -translate-y-1/2 rounded-full"
							/>
						)}
					</div>
				</div>
			</div>
		);
	}

	const filtersLabel = filterCount > 0 ? `${t("history.filters")} (${filterCount})` : t("history.filters");
	const viewLabel = board ? t("board.switchToList") : t("board.switchToBoard");
	const pickView = (on: boolean) => {
		onBoard(on);
		closeMenu();
	};

	return (
		<div className={shell} data-list-header="row">
			<div className="flex items-center">
				{onBack && <IconButton label={t("common.back")} icon={<ChevronLeft />} onClick={onBack} />}
				<Segmented
					label={t("session.listTabs")}
					value={tab}
					onChange={onTab}
					options={[
						{ value: "sessions", label: t("session.title") },
						{ value: "history", label: t("history.title"), onboarding: "history-tab" },
					]}
					className="shrink overflow-hidden bg-th-tint/[0.04] [&>button]:px-1"
				/>
				<div className="min-w-0 flex-1" data-list-header-room />
				<span className="hidden @min-[18.8rem]:contents">
					<IconButton label={t("common.search")} icon={<Search />} onClick={() => setSearching(true)} />
				</span>
				{sessions ? (
					<span className="hidden @min-[25.1rem]:contents">
						<IconButton
							label={viewLabel}
							icon={board ? <Rows3 /> : <LayoutGrid />}
							onClick={() => onBoard(!board)}
							data-view={board ? "board" : "list"}
						/>
					</span>
				) : (
					onFilters && (
						<span className="hidden @min-[25.1rem]:contents">
							<IconButton
								label={filtersLabel}
								icon={
									<span className="relative inline-flex">
										<SlidersHorizontal />
										{filterCount > 0 && (
											<span className="absolute -right-2 -top-2 min-w-[14px] rounded-full bg-th-text px-1 text-center text-[10px] leading-[14px] tabular-nums text-th-bg">
												{filterCount}
											</span>
										)}
									</span>
								}
								onClick={onFilters}
							/>
						</span>
					)
				)}
				<span className="hidden @min-[22rem]:contents">
					<IconButton
						label={t("session.newSession")}
						icon={<Plus />}
						onClick={onCreate}
						data-onboarding="new-session"
					/>
				</span>
				<FilesPopover
					open={menuOpen}
					onClose={closeMenu}
					placement="down"
					className="w-56"
					trigger={
						<button
							type="button"
							onClick={() => setMenuOpen((v) => !v)}
							aria-label={t("common.more")}
							title={t("common.more")}
							aria-expanded={menuOpen}
							data-onboarding="list-more"
							className={`${ICON_BUTTON_CLASS}${menuOpen ? " bg-th-surface-active text-th-text" : ""}`}
						>
							<MoreHorizontal />
						</button>
					}
				>
					<div className="@min-[18.8rem]:hidden">
						<MenuItem
							icon={<Search />}
							onClick={() => {
								closeMenu();
								setSearching(true);
							}}
						>
							{t("common.search")}
						</MenuItem>
					</div>
					<div className="@min-[22rem]:hidden">
						<MenuItem
							icon={<Plus />}
							onClick={() => {
								closeMenu();
								onCreate();
							}}
						>
							{t("session.newSession")}
						</MenuItem>
					</div>
					{(sessions || onFilters) && (
						<div className="@min-[25.1rem]:hidden">
							{sessions ? (
								<>
									<MenuItem icon={<LayoutGrid />} selected={!board} onClick={() => pickView(false)}>
										{t("board.list")}
									</MenuItem>
									<MenuItem icon={<Rows3 />} selected={board} onClick={() => pickView(true)}>
										{t("board.board")}
									</MenuItem>
								</>
							) : (
								<MenuItem
									icon={<SlidersHorizontal />}
									onClick={() => {
										closeMenu();
										onFilters?.();
									}}
								>
									{filtersLabel}
								</MenuItem>
							)}
							<div className="my-1.5 h-px bg-th-border" />
						</div>
					)}
					{onDashboard && (
						<MenuItem
							icon={<BarChart3 />}
							onClick={() => {
								closeMenu();
								onDashboard();
							}}
						>
							{t("dashboard.title")}
						</MenuItem>
					)}
					{onSettings && (
						<MenuItem
							icon={<Settings />}
							onClick={() => {
								closeMenu();
								onSettings();
							}}
						>
							{t("settings.title")}
						</MenuItem>
					)}
				</FilesPopover>
			</div>
		</div>
	);
}
