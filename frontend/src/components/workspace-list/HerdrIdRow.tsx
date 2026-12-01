import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../utils/clipboard";

/**
 * herdr's id for a workspace, tab or pane, with a copy button. It is the name
 * an instruction to an agent can use ("send this to w2H:p6"), and the list is
 * where a person finds which pane they mean.
 */
export function HerdrIdRow({ label, id }: { label: string; id: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), 1500);
		return () => window.clearTimeout(timer);
	}, [copied]);

	return (
		<div className="flex items-center gap-2 rounded-md bg-th-surface-hover px-3 py-1.5">
			<span className="text-[12px] text-th-text-muted shrink-0">{label}</span>
			<code className="flex-1 min-w-0 truncate font-mono text-[13px] text-th-text select-all">
				{id}
			</code>
			<button
				type="button"
				onClick={async () => setCopied(await copyText(id))}
				aria-label={t("session.copyHerdrId", { id })}
				className="shrink-0 inline-flex items-center gap-1 min-h-9 px-2 rounded-md text-[12px] text-th-text-secondary hover:text-th-text hover:bg-th-surface-active transition-colors"
			>
				{copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
				{copied ? t("url.copied") : t("url.copy")}
			</button>
		</div>
	);
}
