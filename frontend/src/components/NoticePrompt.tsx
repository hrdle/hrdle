import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isRexReady } from "../../../shared/rex";
import type { RexReadiness } from "../../../shared/types";
import { useServiceWorkerUpdate } from "../hooks/useServiceWorkerUpdate";
import { authFetch } from "../services/api";
import {
	NOTICES,
	type NoticeConditions,
	currentNotices,
	dismissNotice,
	readDismissed,
	visibleNotices,
} from "../utils/notices";

const API_BASE = import.meta.env.VITE_API_URL || "";
const CONDITIONS_REFRESH_MS = 5 * 60 * 1000;

async function readConditions(): Promise<NoticeConditions> {
	try {
		const res = await authFetch(`${API_BASE}/api/rex/readiness`);
		if (!res.ok) return {};
		const readiness = (await res.json()) as Partial<RexReadiness>;
		if (typeof readiness.installed !== "boolean") return {};
		return { rexNotReady: !isRexReady(readiness as RexReadiness) };
	} catch {
		return {};
	}
}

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
	const [conditions, setConditions] = useState<NoticeConditions>({});
	const needsConditions = currentNotices(NOTICES, dismissed, new Date()).some((n) => n.onlyIf);

	// Asked again now and then: a page opened before signing in gets a 401 the
	// first time, and a machine that has just installed Rex should stop being told.
	useEffect(() => {
		if (!needsConditions) return;
		let cancelled = false;
		const read = () =>
			readConditions().then((next) => {
				if (!cancelled) setConditions(next);
			});
		read();
		const timer = setInterval(read, CONDITIONS_REFRESH_MS);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [needsConditions]);

	const notice = visibleNotices(NOTICES, dismissed, new Date(), conditions)[0];
	if (!notice || updateAvailable) return null;

	return (
		<div
			role="dialog"
			aria-labelledby="hrdle-notice-title"
			className="fixed inset-x-0 top-0 z-[10010] flex justify-center px-3 pt-2 pointer-events-none"
		>
			<div className="pointer-events-auto w-full max-w-md rounded-lg border border-th-border bg-th-surface px-4 py-3 shadow-xl">
				<div className="flex items-start gap-2">
					<p id="hrdle-notice-title" className="flex-1 text-sm font-medium text-th-text">
						{t(`notices.${notice.id}.title`)}
					</p>
					<button
						type="button"
						onClick={() => setDismissed(dismissNotice(notice.id))}
						aria-label={t("notices.dismiss")}
						className="-mr-3 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-th-text-secondary hover:text-th-text"
					>
						<X className="h-4 w-4" />
					</button>
				</div>
				<p className="mt-1 whitespace-pre-line text-xs text-th-text-secondary">{t(`notices.${notice.id}.body`)}</p>
			</div>
		</div>
	);
}
