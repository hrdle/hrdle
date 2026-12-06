import { storageKey } from "./app-storage";

/**
 * A note to everyone who runs this build, shipped with the release. Its words
 * are the i18n keys `notices.<id>.title` and `notices.<id>.body`, in both
 * locales.
 *
 * `until` is what keeps an announcement from outliving its subject: someone who
 * installs after a switch has happened must not be told it is coming. Past that
 * date the notice is not shown, and the next release can delete its entry.
 */
export interface Notice {
	id: string;
	/** Last day it is shown, `YYYY-MM-DD`, local time. */
	until: string;
	/**
	 * Shown only where the server says this holds. Unknown counts as not
	 * holding: a notice telling a machine to install something it already has
	 * is worse than one that shows late.
	 */
	onlyIf?: NoticeCondition;
}

export type NoticeCondition = "rexNotReady";

export type NoticeConditions = Partial<Record<NoticeCondition, boolean>>;

export const NOTICES: Notice[] = [
	{ id: "rexInstall", until: "2027-01-31", onlyIf: "rexNotReady" },
	{ id: "rexMove", until: "2027-01-31" },
];

const DISMISSED_KEY = storageKey("notices-dismissed");

/** Before the conditions: these are the notices whose conditions are worth asking about. */
export function currentNotices(notices: Notice[], dismissed: ReadonlySet<string>, now: Date): Notice[] {
	const today = localDate(now);
	return notices.filter((notice) => !dismissed.has(notice.id) && today <= notice.until);
}

export function visibleNotices(
	notices: Notice[],
	dismissed: ReadonlySet<string>,
	now: Date,
	conditions: NoticeConditions = {},
): Notice[] {
	return currentNotices(notices, dismissed, now).filter((notice) => !notice.onlyIf || conditions[notice.onlyIf] === true);
}

function localDate(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function readDismissed(storage: Pick<Storage, "getItem"> = localStorage): Set<string> {
	try {
		const parsed: unknown = JSON.parse(storage.getItem(DISMISSED_KEY) ?? "[]");
		return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
	} catch {
		return new Set();
	}
}

/**
 * Records a dismissal. Ids no longer in `known` are dropped on the way, so the
 * list does not grow with every notice a release has since deleted.
 */
export function dismissNotice(
	id: string,
	known: Notice[] = NOTICES,
	storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): Set<string> {
	const ids = new Set(known.map((notice) => notice.id));
	const next = new Set([...readDismissed(storage)].filter((d) => ids.has(d)));
	next.add(id);
	try {
		storage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
	} catch {
		// Private mode or a full quota: it shows again next load, which is the safe side.
	}
	return next;
}
