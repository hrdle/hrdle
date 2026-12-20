import { X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServiceWorkerUpdate } from "../hooks/useServiceWorkerUpdate";
import { NOTICES, dismissNotice, readDismissed, visibleNotices } from "../utils/notices";
import { IconButton } from "./ui/IconButton";

/**
 * The release's announcement, one at a time, at the top where the update
 * prompt sits. It waits while an update is waiting: that card already holds
 * the spot, and a notice read on an old build may be about to change.
 *
 * Mounted next to <App /> so every layout gets it from one place.
 */
export function NoticePrompt() {
	const { t } = useTranslation();
	const { updateAvailable } = useServiceWorkerUpdate();
	const [dismissed, setDismissed] = useState(() => readDismissed());

	const notice = visibleNotices(NOTICES, dismissed, new Date())[0];
	if (!notice || updateAvailable) return null;

	return (
		<div
			role="dialog"
			aria-labelledby="hrdle-notice-title"
			className="fixed inset-x-0 top-[var(--phone-chrome-bottom,0px)] z-[10010] flex justify-center px-3 pt-2 pointer-events-none"
		>
			<div className="pointer-events-auto w-full max-w-md rounded-card border border-th-border bg-th-surface px-4 py-3 shadow-sheet">
				<div className="flex items-start gap-2">
					<p id="hrdle-notice-title" className="flex-1 pt-0.5 text-body font-semibold text-th-text">
						{t(`notices.${notice.id}.title`)}
					</p>
					<IconButton
						label={t("notices.dismiss")}
						icon={<X />}
						onClick={() => setDismissed(dismissNotice(notice.id))}
						className="-mr-3 -mt-2.5"
					/>
				</div>
				<p className="mt-1 whitespace-pre-line text-caption text-th-text-secondary">{t(`notices.${notice.id}.body`)}</p>
			</div>
		</div>
	);
}
