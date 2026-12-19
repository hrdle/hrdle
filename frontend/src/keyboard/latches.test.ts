import { describe, expect, test } from "bun:test";
import { activeModifiers, afterKey, modifierCancel, modifierDown, modifierUp, noLatches } from "./latches";

const tap = (l: ReturnType<typeof noLatches>) => modifierUp(modifierDown(l, "ctrl"), "ctrl");

describe("modifier latches", () => {
	test("a tap holds it for the next key, a second keeps it, a third lets it go", () => {
		let l = tap(noLatches());
		expect(l.ctrl.latch).toBe("once");
		l = tap(l);
		expect(l.ctrl.latch).toBe("locked");
		l = tap(l);
		expect(l.ctrl.latch).toBe("off");
	});

	test("a one-key modifier is spent by the key; a kept one is not", () => {
		const once = afterKey(tap(noLatches()));
		expect(once.ctrl.latch).toBe("off");
		const kept = afterKey(tap(tap(noLatches())));
		expect(kept.ctrl.latch).toBe("locked");
	});

	test("held down, it applies to the key typed meanwhile and goes when let go", () => {
		let l = modifierDown(noLatches(), "ctrl");
		expect(activeModifiers(l).ctrl).toBe(true);
		l = afterKey(l);
		expect(activeModifiers(l).ctrl).toBe(true);
		l = afterKey(l);
		expect(activeModifiers(l).ctrl).toBe(true);
		l = modifierUp(l, "ctrl");
		expect(l.ctrl.latch).toBe("off");
	});

	test("a chord on a kept modifier lets it go too", () => {
		let l = tap(tap(noLatches()));
		l = afterKey(modifierDown(l, "ctrl"));
		expect(modifierUp(l, "ctrl").ctrl.latch).toBe("off");
	});

	test("a press the system takes back leaves it as it was", () => {
		const cancelled = modifierCancel(modifierDown(noLatches(), "ctrl"), "ctrl");
		expect(cancelled.ctrl).toEqual(noLatches().ctrl);
		expect(activeModifiers(afterKey(cancelled)).ctrl).toBe(false);
		const kept = modifierCancel(modifierDown(tap(tap(noLatches())), "ctrl"), "ctrl");
		expect(kept.ctrl.latch).toBe("locked");
	});

	test("a click without a press steps on like a tap", () => {
		expect(modifierUp(noLatches(), "shift").shift.latch).toBe("once");
	});
});
