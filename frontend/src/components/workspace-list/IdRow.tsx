import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../utils/clipboard";

/**
 * The backend's id for a workspace, tab or pane, with a copy button. It is the
 * name an instruction to an agent can use, and the list is where a person
 * finds which pane they mean.
 */
export function IdRow({ label, id }: { label: string; id: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), 1500);
		return () => window.clearTimeout(timer);
	}, [copied]);

	return (
		<div className="flex items-center gap-2 rounded-chip bg-th-surface-hover pl-3">
			<span className="text-caption text-th-text-muted shrink-0">{label}</span>
			<code className="flex-1 min-w-0 truncate font-mono text-caption text-th-text select-all">
				{id}
			</code>
			<button
				type="button"
				onClick={async () => setCopied(await copyText(id))}
				aria-label={t("session.copyId", { id })}
				className="shrink-0 inline-flex items-center gap-1 min-h-tap px-3 rounded-chip text-caption text-th-text-secondary hover:text-th-text hover:bg-th-surface-active transition-colors"
			>
				{copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
				{copied ? t("url.copied") : t("url.copy")}
			</button>
		</div>
	);
}
