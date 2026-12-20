import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_PROVIDER_IDS, AGENT_PROVIDERS, type AgentProvider, PLAIN_SHELL, type SessionLaunch } from "../../../../shared/types";
import { MenuItem } from "../ui/MenuItem";
import { Sheet } from "../ui/Sheet";

/**
 * Which agent a new session starts: a field showing the choice, and a sheet
 * listing every agent in the theme's own colours. A native select opened the
 * system's list, white whatever the theme.
 */
export function AgentPicker({
	value,
	onChange,
	isMissing,
}: {
	value: SessionLaunch;
	onChange: (value: SessionLaunch) => void;
	/** The chosen server reports the agent's command is not on its PATH. */
	isMissing: (agent: AgentProvider) => boolean;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const label = (option: SessionLaunch) => {
		if (option === PLAIN_SHELL) return t("session.plainShell");
		const name = t(AGENT_PROVIDERS[option].labelKey);
		return isMissing(option) ? t("session.agentOptionNotInstalled", { agent: name }) : name;
	};
	const choose = (option: SessionLaunch) => {
		onChange(option);
		setOpen(false);
	};
	const options: SessionLaunch[] = [...AGENT_PROVIDER_IDS, PLAIN_SHELL];

	// Arrows walk the rows as they would a list; Tab and Enter already work.
	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
		const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
		const at = rows.indexOf(document.activeElement as HTMLButtonElement);
		const to =
			e.key === "Home"
				? 0
				: e.key === "End"
					? rows.length - 1
					: Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
		e.preventDefault();
		rows[to]?.focus();
	};

	return (
		<>
			<button
				type="button"
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => setOpen(true)}
				data-testid="agent-picker"
				className="flex w-full items-center gap-2 px-3 py-2 bg-th-bg border border-th-border rounded text-th-text text-sm text-left focus:outline-none focus-visible:border-th-text-muted"
			>
				<span className="min-w-0 flex-1 truncate">{label(value)}</span>
				<ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-muted" />
			</button>
			{open && (
				<Sheet label={t("session.agent")} title width="sm" onClose={() => setOpen(false)}>
					<div className="flex flex-col" data-testid="agent-picker-list" onKeyDown={onKeyDown}>
						{options.map((option) => (
							<MenuItem key={option} selected={option === value} onClick={() => choose(option)}>
								{label(option)}
							</MenuItem>
						))}
					</div>
				</Sheet>
			)}
		</>
	);
}
