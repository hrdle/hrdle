import { describe, expect, test } from "bun:test";
import en from "../../i18n/locales/en.json";
import ja from "../../i18n/locales/ja.json";
import { NOTICES, type Notice, dismissNotice, readDismissed, visibleNotices } from "../notices";

function memoryStorage(initial: Record<string, string> = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
	};
}

const list: Notice[] = [
	{ id: "switch", until: "2026-12-20" },
	{ id: "later", until: "2027-01-31" },
];

describe("visibleNotices", () => {
	test("shows notices up to and including their last day", () => {
		expect(visibleNotices(list, new Set(), new Date(2026, 11, 20, 23, 59)).map((n) => n.id)).toEqual(["switch", "later"]);
		expect(visibleNotices(list, new Set(), new Date(2026, 11, 21, 0, 1)).map((n) => n.id)).toEqual(["later"]);
	});

	test("a conditional notice shows only where its condition is known to hold", () => {
		const gated: Notice[] = [{ id: "rex", until: "2027-01-31", onlyIf: "rexNotReady" }, ...list];
		const day = new Date(2026, 11, 6);
		expect(visibleNotices(gated, new Set(), day).map((n) => n.id)).toEqual(["switch", "later"]);
		expect(visibleNotices(gated, new Set(), day, { rexNotReady: false }).map((n) => n.id)).toEqual(["switch", "later"]);
		expect(visibleNotices(gated, new Set(), day, { rexNotReady: true }).map((n) => n.id)).toEqual(["rex", "switch", "later"]);
	});

	test("a dismissed notice stays hidden", () => {
		expect(visibleNotices(list, new Set(["switch"]), new Date(2026, 11, 6)).map((n) => n.id)).toEqual(["later"]);
	});
});

describe("dismissNotice", () => {
	test("remembers the dismissal and forgets ids a release has deleted", () => {
		const storage = memoryStorage();
		dismissNotice("gone", [{ id: "gone", until: "2026-01-01" }], storage);
		const after = dismissNotice("switch", list, storage);
		expect([...after]).toEqual(["switch"]);
		expect([...readDismissed(storage)]).toEqual(["switch"]);
	});

	test("an unreadable record counts as nothing dismissed", () => {
		expect(readDismissed({ getItem: () => "{not json" }).size).toBe(0);
	});
});

describe("NOTICES", () => {
	test("every notice has a title and a body in both locales", () => {
		const tables = { en, ja } as Record<string, { notices?: Record<string, unknown> }>;
		for (const notice of NOTICES) {
			expect(notice.until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			for (const [locale, table] of Object.entries(tables)) {
				const entry = table.notices?.[notice.id] as { title?: string; body?: string } | undefined;
				expect({ locale, id: notice.id, title: !!entry?.title, body: !!entry?.body }).toEqual({ locale, id: notice.id, title: true, body: true });
			}
		}
	});
});
