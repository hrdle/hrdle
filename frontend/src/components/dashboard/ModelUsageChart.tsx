import { useTranslation } from "react-i18next";
import type { ModelUsage } from "../../../../shared/types";
import { formatTokens } from "../../utils/format";
import { Card } from "./Card";
import { SegmentMeter } from "./SegmentMeter";

interface ModelUsageChartProps {
	data: ModelUsage[];
}

/**
 * Each model's share of the tokens, one row each: a meter in the chart's one
 * colour beside the model's name, so nothing has to be matched up through a
 * legend of hues.
 */
export function ModelUsageChart({ data }: ModelUsageChartProps) {
	const { t } = useTranslation();

	if (data.length === 0) {
		return (
			<Card title={t("dashboard.modelUsageWindow")}>
				<div className="text-caption text-cv-text-muted">{t("dashboard.noData")}</div>
			</Card>
		);
	}

	const modelTotal = (m: ModelUsage) =>
		m.totalTokensIn + m.totalTokensOut + m.totalCacheRead;

	const sorted = [...data].sort((a, b) => modelTotal(b) - modelTotal(a));
	const total = sorted.reduce((sum, m) => sum + modelTotal(m), 0);

	return (
		<Card
			title={t("dashboard.modelUsageWindow")}
			aside={
				<span className="instrument shrink-0 text-body text-cv-text">{formatTokens(total)}</span>
			}
		>
			<ul className="space-y-1.5">
				{sorted.map((model) => {
					const share = total > 0 ? modelTotal(model) / total : 0;
					return (
						<li
							key={model.model}
							className="grid grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-3 text-caption"
							title={`${model.model}: in ${formatTokens(model.totalTokensIn)} / out ${formatTokens(model.totalTokensOut)} / cache ${formatTokens(model.totalCacheRead)}`}
						>
							<span className="truncate text-cv-text-secondary">{model.model}</span>
							<SegmentMeter value={share} />
							<span className="instrument w-12 text-right text-cv-text">
								{formatTokens(modelTotal(model))}
							</span>
						</li>
					);
				})}
			</ul>
		</Card>
	);
}
