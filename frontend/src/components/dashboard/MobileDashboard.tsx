import { BarChart3, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentProvider } from "../../../../shared/types";
import { useBackCloses } from "../../hooks/useBackCloses";
import { Dashboard } from "./Dashboard";

interface MobileDashboardProps {
	onClose: () => void;
	/** The agent in use, shown first in the dashboard's picker. */
	defaultAgent?: AgentProvider;
}

/**
 * The dashboard on a phone: the whole screen, because half of 393px is not a
 * dashboard.
 *
 * z-[70] so it also covers the session list (z-[60]) - the list header has a
 * dashboard button of its own, and closing this drops the reader back onto
 * whichever of the two opened it.
 */
export function MobileDashboard({ onClose, defaultAgent }: MobileDashboardProps) {
	const { t } = useTranslation();
	useBackCloses(onClose);

	return (
		<div className="fixed inset-0 z-[70] flex flex-col bg-th-bg animate-modal-in">
			<div className="shrink-0 px-4 pt-3 pb-3 border-b border-th-tint/[0.06]">
				<div className="flex items-center justify-between gap-2">
					<h2 className="inline-flex items-center gap-1.5 px-1 text-sm font-medium text-th-text">
						<BarChart3 className="w-4 h-4" />
						{t("dashboard.title")}
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label={t("common.close")}
						className="p-2 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors"
					>
						<X className="w-5 h-5" />
					</button>
				</div>
			</div>
			{/* Dashboard brings its own scroller; nesting a second one here made a
			    flick land on whichever the finger happened to be over. */}
			{/* The scrolling end needs room for the same reason the list does
			    (.scroll-bottom-room in index.css). Only here: the side panel on a
			    PC or tablet does not end at the edge of the screen. */}
			<div className="flex-1 min-h-0 flex flex-col">
				<Dashboard className="flex-1 min-h-0 scroll-bottom-room" defaultAgent={defaultAgent} />
			</div>
		</div>
	);
}
