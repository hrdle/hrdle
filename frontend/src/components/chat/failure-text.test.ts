import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import en from "../../i18n/locales/en.json";
import ja from "../../i18n/locales/ja.json";
import { failureText } from "./failure-text";

const t = ((key: string, values?: { reason: string }) => (values ? `${key}(${values.reason})` : key)) as unknown as TFunction;
const gaveUp = new DOMException("signal is aborted without reason", "AbortError");

test("no answer is said in words of its own, and not as a failure", () => {
	expect(failureText(t, gaveUp, "conversation.composerStopFailed")).toBe("conversation.noAnswer");
	expect(failureText(t, gaveUp, null)).toBe("conversation.noAnswer");
	expect(failureText(t, gaveUp, "conversation.composerSendFailed", "conversation.composerNoAnswer")).toBe("conversation.composerNoAnswer");
	for (const { conversation } of [en, ja]) {
		expect(conversation.noAnswer).toBeTruthy();
		expect(conversation.composerNoAnswer).toBeTruthy();
	}
});

test("any other failure keeps its reason", () => {
	expect(failureText(t, new Error("gone"), "conversation.composerStopFailed")).toBe("conversation.composerStopFailed(gone)");
	expect(failureText(t, new Error("gone"), null)).toBe("gone");
});
