import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatRelativeTime } from "../../utils/format";
import { Lamp } from "../Lamp";
import { Button } from "../ui/Button";
import type { PaneQuestion } from "./usePaneQuestion";

interface QuestionCardProps {
	question: PaneQuestion;
	busy: boolean;
	error: string | null;
	onAnswer: (choices: number[], text?: string) => void;
	/** A single choice's free-text row was chosen: its words are written in the composer. */
	onWrite: () => void;
	/** When the pane began waiting (ISO), for the card's age; absent when nobody saw it. */
	since?: string;
	/** Leaves the question unanswered (Esc). The card shows no such button without it. */
	onCancel?: () => void;
}

/**
 * The question the pane waits on, above the composer. A single choice answers
 * on tap; a multi-select is ticked here and sent with its own button, because
 * a tap that also sent would leave no way to pick a second box. A multi-select's
 * free-text row takes its words in the card, since they go with the ticks.
 */
export function QuestionCard({ question, busy, error, onAnswer, onWrite, since, onCancel }: QuestionCardProps) {
	const { t, i18n } = useTranslation();
	const [ticked, setTicked] = useState<Set<number>>(new Set());
	const [fieldText, setFieldText] = useState("");
	const fieldOption = question.multiSelect
		? question.options.find((o) => o.freeText)
		: undefined;
	const fieldTicked = fieldOption ? ticked.has(fieldOption.index) : false;
	const canSubmit = !busy && ticked.size > 0 && !(fieldTicked && !fieldText.trim());
	const submit = () =>
		onAnswer(
			[...ticked].sort((a, b) => a - b),
			fieldTicked ? fieldText.trim() : undefined,
		);

	// Keyed on the id alone: the question is re-read every few seconds and each
	// read is a new `options` array, so depending on it cleared the ticks and the
	// typed words mid-answer. The id changes exactly when the question does.
	// biome-ignore lint/correctness/useExhaustiveDependencies: options is read only when the question changes
	useEffect(() => {
		setTicked(
			new Set(question.options.filter((o) => o.checked).map((o) => o.index)),
		);
		setFieldText("");
	}, [question.questionId]);

	const whoAsks = t(
		question.kind === "permission"
			? question.agent === "codex"
				? "conversation.permissionWaitingCodex"
				: question.agent === "sakana"
					? "conversation.permissionWaitingSakana"
					: question.agent === "antigravity"
						? "conversation.permissionWaitingAntigravity"
						: "conversation.permissionWaiting"
			: question.agent === "antigravity"
				? "conversation.questionWaitingAntigravity"
				: "conversation.questionWaiting",
	);
	const age = since ? formatRelativeTime(since, t, i18n.language) : "";

	return (
		<section
			aria-label={whoAsks}
			className="mx-auto mb-2 flex max-h-[45vh] max-w-3xl flex-col overflow-hidden rounded-card border border-cv-border bg-cv-surface"
			data-testid="chat-question"
		>
			<div className="flex min-w-0 items-center gap-2.5 px-3.5 pt-3">
				<Lamp state="needsYou" size="sm" />
				<span className="shrink-0 font-bold text-[13px] text-cv-text">{t("board.needsYou")}</span>
				<span className="min-w-0 flex-1 truncate text-cv-text-muted text-xs" title={whoAsks}>
					{whoAsks}
				</span>
				{age && <span className="shrink-0 font-mono text-cv-text-muted text-xs">{age}</span>}
			</div>
			<div className="min-h-0 overflow-y-auto px-3.5 pb-3">
				{question.kind === "permission" && question.title && (
					<div className="pt-2 text-cv-text-secondary text-xs">{question.title}</div>
				)}
				{question.detail && (
					<pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-control border border-cv-border bg-cv-bg px-2.5 py-2 font-mono text-[12.5px] text-cv-text-secondary leading-snug">
						{question.detail}
					</pre>
				)}
				<div className="pt-2 pb-2.5 font-semibold text-[16px] text-cv-text leading-snug whitespace-pre-wrap">
					{question.question}
				</div>
				<div className="flex flex-col gap-2">
					{question.options.map((option, i) => {
						const isTicked = ticked.has(option.index);
						const writes = option.freeText && !option.textOptional && !question.multiSelect;
						return (
							<div key={option.index}>
								<button
									type="button"
									disabled={busy}
									aria-pressed={question.multiSelect ? isTicked : undefined}
									onClick={() => {
										if (writes) {
											onWrite();
											return;
										}
										if (!question.multiSelect) {
											onAnswer([option.index]);
											return;
										}
										setTicked((prev) => {
											const next = new Set(prev);
											if (next.has(option.index)) next.delete(option.index);
											else next.add(option.index);
											return next;
										});
									}}
									className={`flex w-full items-center gap-3 rounded-control px-3 py-2 text-left transition-colors hover:bg-cv-surface-hover disabled:opacity-50 ${
										option.description || option.textOptional ? "min-h-14" : "min-h-tap"
									} ${
										isTicked
											? "border-[1.5px] border-key bg-cv-bg"
											: writes
												? "border border-cv-border border-dashed"
												: "border border-cv-border"
									}`}
								>
									<span
										className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-chip font-mono font-semibold text-[13px] ${
											isTicked ? "bg-key text-key-text" : "bg-cv-surface-hover text-cv-text-secondary"
										}`}
									>
										{!question.multiSelect ? (
											i + 1
										) : isTicked ? (
											<svg
												className="h-3.5 w-3.5"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												strokeWidth={3}
												strokeLinecap="round"
												strokeLinejoin="round"
												aria-hidden="true"
											>
												<path d="M5 12l5 5 9-10" />
											</svg>
										) : null}
									</span>
									<span className="flex min-w-0 flex-col">
										<span
											className={
												writes
													? "text-[14px] text-cv-text-secondary"
													: "font-semibold text-[15px] text-cv-text"
											}
										>
											{option.label}
										</span>
										{option.description && (
											<span className="text-[13px] text-cv-text-muted [overflow-wrap:anywhere]">{option.description}</span>
										)}
										{option.textOptional && (
											<span className="text-[13px] text-cv-text-muted">
												{t("conversation.permissionDenyHint")}
											</span>
										)}
									</span>
								</button>
								{option.freeText && question.multiSelect && isTicked && (
									<div className="pt-2 pl-[46px]">
										<input
											value={fieldText}
											onChange={(e) => setFieldText(e.target.value)}
											// Enter in the answer field sends, as the button under it does.
											onKeyDown={(e) => {
												if (e.key !== "Enter" || e.nativeEvent.isComposing || !canSubmit) return;
												e.preventDefault();
												submit();
											}}
											lang="ja"
											aria-label={option.label}
											placeholder={t("conversation.questionWriteAnswer")}
											className="w-full rounded-control border border-cv-border bg-cv-bg px-2.5 py-1.5 text-cv-text placeholder:text-cv-text-muted focus:outline-none"
											style={{ fontSize: "16px" }}
										/>
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
			{(question.multiSelect || onCancel) && (
				<div className="flex gap-2 border-cv-border border-t px-3.5 py-2.5">
					{onCancel && (
						<Button className="flex-1" disabled={busy} onClick={onCancel}>
							{t("conversation.questionCancel")}
						</Button>
					)}
					{question.multiSelect && (
						<Button
							variant="primary"
							className="flex-[2]"
							disabled={!canSubmit}
							onClick={submit}
						>
							{t("conversation.questionSubmit")}
						</Button>
					)}
				</div>
			)}
			{error && (
				<div className="border-cv-border border-t px-3.5 py-2 text-danger text-xs" role="alert">
					{t("conversation.questionFailed", { reason: error })}
				</div>
			)}
		</section>
	);
}
