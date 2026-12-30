import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";
import type { PanelKey } from "./usePanePanel";

type PanelAgent = "claude" | "codex" | "sakana" | "antigravity";

const HEADINGS: Record<PanelAgent, string> = {
	claude: "conversation.panelOpen",
	codex: "conversation.panelOpenCodex",
	sakana: "conversation.panelOpenSakana",
	antigravity: "conversation.panelOpenAntigravity",
};

interface PanelCardProps {
	/** Whose screen it is, for the card's heading. */
	agent?: PanelAgent;
	lines: string[];
	busy: boolean;
	error: string | null;
	/** Hrdle's keyboard is up: the text gives way to it and to what is being written. */
	short?: boolean;
	onKey: (key: PanelKey) => void;
}

const ARROWS: Array<{ key: PanelKey; label: string; path: string }> = [
	{ key: "left", label: "conversation.panelLeft", path: "M15 6l-6 6 6 6" },
	{ key: "up", label: "conversation.panelUp", path: "M6 15l6-6 6 6" },
	{ key: "down", label: "conversation.panelDown", path: "M6 9l6 6 6-6" },
	{ key: "right", label: "conversation.panelRight", path: "M9 6l6 6-6 6" },
];

/**
 * The background tasks panel offers `x to stop` for the row it has selected,
 * on a key line that wraps on a narrow pane: the lines after the last blank one.
 */
function offersStop(lines: string[]): boolean {
	const blank = lines.findLastIndex((l) => l.trim() === "");
	const keys = lines
		.slice(blank + 1)
		.map((l) => l.trim())
		.join(" ");
	return /(^|·)\s*x to stop\s*(·|$)/.test(keys);
}

/**
 * A panel Claude Code drew over its input box or Antigravity CLI under its own, or a picker Codex or Sakana Code drew in its
 * place, shown as the text it is, with
 * the keys it is driven by. The text keeps its columns - usage bars and tables
 * are laid out in them - so a narrow screen scrolls it sideways rather than
 * wrapping it into nonsense.
 *
 * Folding it only makes room in the chat: the panel stays open on the agent's
 * screen until Close sends it an Esc.
 */
export function PanelCard({ agent, lines, busy, error, short = false, onKey }: PanelCardProps) {
	const { t } = useTranslation();
	const [folded, setFolded] = useState(false);
	return (
		<div
			className="mx-auto mb-2 flex max-h-[45vh] max-w-3xl flex-col overflow-hidden rounded-card border border-cv-text-muted/40 bg-cv-surface"
			data-testid="chat-panel"
		>
			<div className="flex shrink-0 items-center gap-2 py-1 pr-1.5 pl-1">
				<button
					type="button"
					aria-expanded={!folded}
					onClick={() => setFolded(!folded)}
					className="flex min-h-tap min-w-0 flex-1 items-center gap-2 rounded-control px-2.5 text-left text-cv-text-secondary text-body hover:bg-cv-surface-hover"
				>
					<Glyph path={folded ? "M9 6l6 6-6 6" : "M6 9l6 6 6-6"} />
					<span className="min-w-0 truncate">{t(HEADINGS[agent ?? "claude"])}</span>
				</button>
				<Button disabled={busy} onClick={() => onKey("esc")}>
					{t("conversation.panelClose")}
				</Button>
			</div>
			{!folded && (
				<div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-2.5 pb-2.5">
					<pre
						className={`min-h-12 overflow-auto rounded-control border border-cv-border bg-cv-bg px-2.5 py-2 font-mono text-[11.5px] text-cv-text-secondary leading-snug ${short ? "max-h-24" : ""}`}
					>
						{lines.join("\n")}
					</pre>
					{/* One row where the card is wide enough, as on a phone held sideways. */}
					<div className="flex shrink-0 flex-wrap gap-2">
						{offersStop(lines) && (
							<Button
								variant="danger"
								className="grow basis-40 whitespace-nowrap px-2!"
								disabled={busy}
								onClick={() => onKey("x")}
							>
								{t("conversation.panelStopTask")}
							</Button>
						)}
						<div className="flex grow-[3] basis-72 gap-2">
							{ARROWS.map((a) => (
								<Button
									key={a.key}
									className="flex-1 px-0!"
									disabled={busy}
									onClick={() => onKey(a.key)}
									aria-label={t(a.label)}
								>
									<Glyph path={a.path} />
								</Button>
							))}
							<Button
								className="flex-1 whitespace-nowrap px-0!"
								disabled={busy}
								onClick={() => onKey("enter")}
							>
								{t("conversation.panelEnter")}
							</Button>
						</div>
					</div>
				</div>
			)}
			{error && (
				<div className="shrink-0 px-3.5 pb-2 text-danger text-xs" role="alert">
					{error}
				</div>
			)}
		</div>
	);
}

function Glyph({ path }: { path: string }) {
	return (
		<svg
			className="h-5 w-5 shrink-0"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={path} />
		</svg>
	);
}
