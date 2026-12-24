import { describe, expect, test } from "bun:test";
import { coversLikeKeyboard } from "./system-keyboard";

describe("coversLikeKeyboard", () => {
	const cases: [string, number, { height: number; scale: number }, boolean][] = [
		["nothing over the page", 800, { height: 800, scale: 1 }, false],
		["a keyboard on a phone held upright", 800, { height: 480, scale: 1 }, true],
		["a keyboard on a phone held sideways", 360, { height: 170, scale: 1 }, true],
		["the address bar", 800, { height: 744, scale: 1 }, false],
		["the strip shown with a hardware keyboard", 800, { height: 740, scale: 1 }, false],
		["a pinch", 800, { height: 400, scale: 2 }, false],
		["a keyboard on a page pinched larger", 800, { height: 240, scale: 2 }, true],
	];
	for (const [name, layout, view, up] of cases) {
		test(`${name}: ${up}`, () => expect(coversLikeKeyboard(layout, view)).toBe(up));
	}
});
