import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { isPhone } from "../../utils/device-type";
import { Button } from "./Button";
import { Sheet } from "./Sheet";

export interface DialogProps {
	/** The question, ending in a question mark: "Delete this session?" */
	title: string;
	/** What will happen, in a sentence or two, before anyone presses the verb. */
	message?: ReactNode;
	/** The verb itself ("Delete", "Restart") - never "OK" or "Confirm". */
	confirmLabel: string;
	onConfirm: () => void;
	onClose: () => void;
	/** The verb cannot be taken back: red text on the confirm. */
	danger?: boolean;
	/** The verb is running: both buttons wait. */
	busy?: boolean;
	cancelLabel?: string;
	phone?: boolean;
}

/**
 * A confirmation, and nothing else. Only for what cannot be undone; anything
 * that can is done at once and offered back on a toast. A phone gets it from
 * below with the verb under the thumb, a tablet in the middle.
 */
export function Dialog({
	title,
	message,
	confirmLabel,
	onConfirm,
	onClose,
	danger = false,
	busy = false,
	cancelLabel,
	phone,
}: DialogProps) {
	const { t } = useTranslation();
	const [fromBelow] = useState(() => phone ?? isPhone());
	const messageId = useId();
	const cancel = cancelLabel ?? t("common.cancel");
	const confirm = (
		<Button
			variant={danger ? "danger" : "primary"}
			block={fromBelow}
			aria-disabled={busy || undefined}
			onClick={busy ? undefined : onConfirm}
			data-autofocus={danger ? undefined : true}
		>
			{confirmLabel}
		</Button>
	);
	const back = (
		<Button
			variant="quiet"
			block={fromBelow}
			aria-disabled={busy || undefined}
			onClick={busy ? undefined : onClose}
			data-autofocus={danger ? true : undefined}
		>
			{cancel}
		</Button>
	);

	return (
		<Sheet
			label={title}
			title
			closeButton={false}
			describedBy={message ? messageId : undefined}
			onClose={busy ? () => {} : onClose}
			phone={fromBelow}
			width="sm"
			role="alertdialog"
		>
			{message && (
				<div id={messageId} className="text-body text-th-text-secondary">
					{message}
				</div>
			)}
			{fromBelow ? (
				<div className="mt-5 flex flex-col gap-1">
					{confirm}
					{back}
				</div>
			) : (
				<div className="mt-5 flex justify-end gap-2">
					{back}
					{confirm}
				</div>
			)}
		</Sheet>
	);
}
