import { expect, test } from "bun:test";
import { parseVoiceAutoSend } from "./useVoiceAutoSend";

test("sending without a tap is off until it is asked for", () => {
	for (const saved of [null, "", "{", "null", "1", "{}", '{"enabled":"yes"}']) {
		expect(parseVoiceAutoSend(saved)).toEqual({ enabled: false, silenceMs: 2000, continuous: false });
	}
});

test("a saved choice is read back, and an unknown length falls back", () => {
	expect(parseVoiceAutoSend('{"enabled":true,"silenceMs":3000}')).toEqual({
		enabled: true,
		silenceMs: 3000,
		continuous: false,
	});
	expect(parseVoiceAutoSend('{"enabled":true,"silenceMs":0}')).toEqual({
		enabled: true,
		silenceMs: 2000,
		continuous: false,
	});
	expect(parseVoiceAutoSend('{"enabled":true,"silenceMs":2000,"continuous":true}').continuous).toBe(true);
});
