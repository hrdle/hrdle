import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import { STATE_NAMES, TERMS } from "./terms";

const ROOT = join(import.meta.dir, "..", "..", "..");

type Table = { [key: string]: string | Table };

function flatten(table: Table, prefix = ""): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(table)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (typeof value === "string") out[path] = value;
		else Object.assign(out, flatten(value, path));
	}
	return out;
}

/** i18next's plural suffixes: ja has only `_other` (or none), en `_one` and `_other`. */
const baseKey = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, "");

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** Split strings by the language they are written in. */
function byLanguage(strings: string[]): { ja: string[]; en: string[] } {
	return {
		ja: strings.filter((s) => JAPANESE.test(s)),
		en: strings.filter((s) => !JAPANESE.test(s) && /[A-Za-z]{2,}/.test(s)),
	};
}

/**
 * The values of a TypeScript table of strings: whatever is quoted after a
 * key's colon, in any of the three quotes, one word or many. Template
 * expressions stay in, which is what is shown.
 */
function tableValues(file: string): { ja: string[]; en: string[] } {
	const text = readFileSync(join(ROOT, file), "utf8");
	const values = [...text.matchAll(/:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]);
	return byLanguage(values);
}

/** Every string in a JSON file, wherever it sits. */
function jsonStrings(file: string): { ja: string[]; en: string[] } {
	const out: string[] = [];
	const walk = (v: unknown) => {
		if (typeof v === "string") out.push(v);
		else if (v && typeof v === "object") for (const child of Object.values(v)) walk(child);
	};
	walk(JSON.parse(readFileSync(join(ROOT, file), "utf8")));
	return byLanguage(out);
}

function offenders(lang: "ja" | "en", texts: Record<string, string>): string[] {
	return TERMS.flatMap((term) =>
		term.avoid[lang].flatMap((pattern) =>
			Object.entries(texts)
				.filter(([, text]) => pattern.test(text))
				.map(([where, text]) => `${where}: "${text}" (say "${term[lang]}", not ${pattern})`),
		),
	);
}

const asRecord = (list: string[], file: string) => Object.fromEntries(list.map((s, i) => [`${file}#${i}`, s]));

describe("term table", () => {
	const jaFlat = flatten(ja as Table);
	const enFlat = flatten(en as Table);

	test("ja.json says each thing by its one name", () => {
		expect(offenders("ja", jaFlat)).toEqual([]);
	});

	test("en.json says each thing by its one name", () => {
		expect(offenders("en", enFlat)).toEqual([]);
	});

	for (const [file, read] of [
		["backend/src/i18n/index.ts", tableValues],
		["glasses/src/i18n.ts", tableValues],
		// The widget's sample, which the Even app shows before the first fetch.
		["glasses/widget/manifest.template.json", jsonStrings],
	] as const) {
		test(`${file} says each thing by its one name`, () => {
			const { ja: jaText, en: enText } = read(file);
			expect([...offenders("ja", asRecord(jaText, file)), ...offenders("en", asRecord(enText, file))]).toEqual([]);
		});
	}

	test("the board's four states are the same words in both languages", () => {
		for (const [key, name] of [
			["board.needsYou", STATE_NAMES[0]],
			["board.unseen", STATE_NAMES[1]],
			["board.working", STATE_NAMES[2]],
			["board.idle", STATE_NAMES[3]],
		] as const) {
			expect(jaFlat[key]).toBe(name);
			expect(enFlat[key]).toBe(name);
		}
	});
});

describe("locale keys", () => {
	test("en.json and ja.json carry the same keys", () => {
		const jaKeys = new Set(Object.keys(flatten(ja as Table)).map(baseKey));
		const enKeys = new Set(Object.keys(flatten(en as Table)).map(baseKey));
		expect([...enKeys].filter((k) => !jaKeys.has(k)).sort()).toEqual([]);
		expect([...jaKeys].filter((k) => !enKeys.has(k)).sort()).toEqual([]);
	});
});
