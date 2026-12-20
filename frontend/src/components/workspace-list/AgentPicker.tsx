import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
	label: fieldLabel,
	value,
	onChange,
	isMissing,
}: {
	/** The field's name, shown above it and read with its value. */
	label: string;
	value: SessionLaunch;
	onChange: (value: SessionLaunch) => void;
	/** The chosen server reports the agent's command is not on its PATH. */
	isMissing: (agent: AgentProvider) => boolean;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const labelId = useId();
	const valueId = useId();
	const list = useRef<HTMLDivElement>(null);

	// Focus lands on the chosen row without scrolling (the sheet's own rule),
	// so on a short screen the list would open at its top with focus out of view.
	useEffect(() => {
		if (open) list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
	}, [open]);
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

	// Arrows walk the rows as they would a list, and a letter goes to the next
	// row starting with it, as a select did; Tab and Enter already work.
	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
		const at = rows.indexOf(document.activeElement as HTMLButtonElement);
		let to: number;
		if (e.key === "Home") to = 0;
		else if (e.key === "End") to = rows.length - 1;
		else if (e.key === "ArrowDown" || e.key === "ArrowUp")
			to = Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
		else if (e.key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey && e.key.trim()) {
			const key = e.key.toLocaleLowerCase();
			const order = rows.map((_, i) => (at + 1 + i) % rows.length);
			to = order.find((i) => rows[i].textContent?.trim().toLocaleLowerCase().startsWith(key)) ?? -1;
			if (to < 0) return;
		} else return;
		e.preventDefault();
		rows[to]?.focus();
	};

	return (
		<>
			<span id={labelId} className="text-xs text-th-text-secondary mb-1 block">
				{fieldLabel}
			</span>
			<button
				type="button"
				aria-labelledby={`${labelId} ${valueId}`}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => setOpen(true)}
				data-testid="agent-picker"
				className="flex w-full items-center gap-2 px-3 py-2 bg-th-bg border border-th-border rounded text-th-text text-sm text-left focus:outline-none focus-visible:border-th-text-muted"
			>
				<span id={valueId} className="min-w-0 flex-1 truncate">
					{label(value)}
				</span>
				<ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-muted" />
			</button>
			{/*
			 * Into <body>: drawn inside the modal, its z-index would only count
			 * within the modal's, and the floating keyboard would cover the
			 * bottom rows, which a native select's list never was.
			 */}
			{open &&
				createPortal(
					<Sheet label={fieldLabel} title width="sm" aboveKeyboard onClose={() => setOpen(false)}>
						<div ref={list} className="flex flex-col" data-testid="agent-picker-list" onKeyDown={onKeyDown}>
							{options.map((option) => (
								<MenuItem key={option} selected={option === value} onClick={() => choose(option)}>
									{label(option)}
								</MenuItem>
							))}
						</div>
					</Sheet>,
					document.body,
				)}
		</>
	);
}
