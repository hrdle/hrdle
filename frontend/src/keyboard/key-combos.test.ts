import { describe, expect, test } from "bun:test";
import { KeyComboUseSchema } from "../../../shared/key-combos";
import { comboCounter, comboOf, controlCombo } from "./key-combos";
import { controlCode } from "./terminal-keys";

describe("key combinations", () => {
	test("are named by the modifiers held", () => {
		expect(comboOf("tab", { ctrl: false, shift: true })).toBe("S-Tab");
		expect(comboOf("left", { ctrl: true, shift: true })).toBe("C-S-Left");
		expect(comboOf("left", { ctrl: false, shift: false })).toBeNull();
		expect(comboOf("enter", { ctrl: false, shift: true })).toBeNull();
	});

	test("every character that makes a control code has a name the server takes", () => {
		for (let i = 32; i < 127; i++) {
			const c = String.fromCharCode(i);
			if (!controlCode(c)) continue;
			expect(KeyComboUseSchema.safeParse({ program: "shell", combo: controlCombo(c) }).success, c).toBe(true);
		}
	});

	test("held down, one counts once", () => {
		let now = 0;
		const sent: string[] = [];
		const count = comboCounter((u) => sent.push(u.combo), () => now);
		for (let i = 0; i < 20; i++, now += 70) count({ program: "shell", combo: "C-Left" });
		now += 500;
		count({ program: "shell", combo: "C-Left" });
		count({ program: "shell", combo: "C-c" });
		expect(sent).toEqual(["C-Left", "C-Left", "C-c"]);
	});
});
