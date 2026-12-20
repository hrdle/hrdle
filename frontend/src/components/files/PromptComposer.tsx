import { Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";

interface PromptComposerProps {
	filePath: string;
	startLine: number;
	endLine: number;
	selectedCode: string;
	language?: string;
	onSubmit: (formattedPrompt: string) => void;
	onClose: () => void;
}

export function PromptComposer({
	filePath,
	startLine,
	endLine,
	selectedCode,
	language,
	onSubmit,
	onClose,
}: PromptComposerProps) {
	const { t } = useTranslation();
	const [comment, setComment] = useState("");
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		textareaRef.current?.focus();
	}, []);

	const lineRange =
		startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;

	const handleSubmit = () => {
		const lang = language && language !== "plaintext" ? language : "";
		const parts = [
			`${filePath}:${lineRange}`,
			`\`\`\`${lang}`,
			selectedCode,
			"```",
		];
		if (comment.trim()) {
			parts.push(comment.trim());
		}
		onSubmit(parts.join("\n"));
	};

	return (
		<div className="fixed inset-x-0 bottom-0 z-50 bg-th-surface border-t border-th-border shadow-2xl p-3 animate-slide-up">
			<div className="max-w-lg mx-auto">
				{/* Header */}
				<div className="flex items-center justify-between mb-2">
					<span className="text-xs text-th-text-secondary font-mono">
						{filePath}:{lineRange}
					</span>
					<button
						type="button"
						onClick={onClose}
						className="text-th-text-muted hover:text-th-text p-1"
					>
						<X className="w-4 h-4" />
					</button>
				</div>

				{/* Selected code preview */}
				<pre className="text-xs bg-th-bg rounded p-2 mb-2 max-h-24 overflow-auto text-th-text-secondary font-mono">
					{selectedCode}
				</pre>

				{/* Comment textarea */}
				<textarea
					ref={textareaRef}
					value={comment}
					onChange={(e) => setComment(e.target.value)}
					placeholder={t("files.addComment")}
					rows={2}
					className="w-full px-3 py-2 bg-th-bg border border-th-border rounded text-th-text placeholder-th-text-muted focus:outline-none focus:border-th-text-muted resize-none text-sm"
				/>

				{/* Actions */}
				<div className="flex justify-end gap-2 mt-2">
					<Button variant="quiet" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" onClick={handleSubmit} icon={<Copy className="h-4 w-4" />}>
						{t("files.copyPrompt")}
					</Button>
				</div>
			</div>
		</div>
	);
}
