import { BarChart3, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentProvider } from "../../../shared/types";
import { Dashboard } from "./dashboard/Dashboard";

interface DashboardPanelProps {
	isOpen: boolean;
	onClose: () => void;
	/** The agent in use, shown first in the dashboard's picker. */
	defaultAgent?: AgentProvider;
	/**
	 * Files open beside the panes rather than over them, so nothing needs the
	 * panel raised, and the tablet's keyboard may sit over it.
	 */
	flat?: boolean;
}

export function DashboardPanel({
	isOpen,
	onClose,
	defaultAgent,
	flat,
}: DashboardPanelProps) {
	const { t } = useTranslation();

	if (!isOpen) return null;

	return (
		<div
			className={`w-[360px] xl:w-[420px] 2xl:w-[480px] shrink-0 flex flex-col bg-th-bg border-l border-th-border ${
				flat ? "" : "z-[60]"
			}`}
		>
			{/* Header */}
			<div className="shrink-0 px-4 pt-3 pb-3 border-b border-th-tint/[0.06]">
				<div className="flex items-center justify-between max-w-lg">
					<h2 className="inline-flex items-center gap-1.5 px-1 text-sm font-medium text-th-text">
						<BarChart3 className="w-4 h-4" />
						{t("dashboard.title")}
					</h2>
					<div className="flex items-center gap-1">
						<button
							type="button"
							onClick={onClose}
							aria-label={t("common.close")}
							className="p-2 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors"
						>
							<X className="w-[18px] h-[18px]" />
						</button>
					</div>
				</div>
			</div>

			{/* Content. Dashboard scrolls itself, so this wrapper must not — two
			    nested scrollers meant a flick could move either one, and which
			    depended on where the finger landed. */}
			<div className="flex-1 min-h-0 flex flex-col">
				<Dashboard className="flex-1 min-h-0" compact defaultAgent={defaultAgent} />
			</div>
		</div>
	);
}
