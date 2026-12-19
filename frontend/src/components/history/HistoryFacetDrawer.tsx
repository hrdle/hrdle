import { useTranslation } from "react-i18next";
import { Sheet } from "../ui/Sheet";

interface HistoryFacetDrawerProps {
	open: boolean;
	onClose: () => void;
	children: React.ReactNode;
}

/** Bottom-sheet wrapper for the facet sidebar on narrow screens. */
export function HistoryFacetDrawer({
	open,
	onClose,
	children,
}: HistoryFacetDrawerProps) {
	const { t } = useTranslation();
	if (!open) return null;
	return (
		<Sheet label={t("history.filters")} title phone onClose={onClose}>
			{children}
		</Sheet>
	);
}
