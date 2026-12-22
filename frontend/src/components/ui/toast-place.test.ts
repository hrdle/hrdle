import { describe, expect, test } from "bun:test";
import { placeToast, type ToastSurroundings } from "./toast-place";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

const place = (s: Partial<ToastSurroundings> & Pick<ToastSurroundings, "own" | "screen">) =>
	placeToast({ keyboard: null, header: null, field: null, others: [], heightAt: () => 80, ...s });

describe("placeToast", () => {
	const screen = { width: 1080, height: 810 };
	const own = box(300, 666, 480, 48);
	const header = box(0, 0, 1080, 48);

	test("stays without a keyboard, and beside one it does not reach", () => {
		expect(place({ own, screen, header })).toBeNull();
		expect(place({ own, screen, keyboard: box(0, 500, 300, 310) })).toBeNull();
		expect(place({ own, screen, keyboard: box(300, 50, 400, 300) })).toBeNull();
	});

	test("goes as far above the keyboard as it stood from the bottom edge", () => {
		expect(place({ own, screen, header, keyboard: box(678, 528, 402, 282) })).toEqual({ left: 300, width: 480, top: 384 });
	});

	test("clears a field above the keyboard", () => {
		const field = box(0, 400, 1080, 128);
		expect(place({ own, screen, header, keyboard: box(678, 528, 402, 282), field })?.top).toBe(400 - 8 - 48);
	});

	test("stacks on the toast that was there first, with or without a keyboard", () => {
		expect(place({ own, screen, others: [own] })?.top).toBe(666 - 8 - 48);
		const first = box(300, 384, 480, 48);
		expect(place({ own, screen, keyboard: box(678, 528, 402, 282), others: [first] })?.top).toBe(384 - 8 - 48);
	});
});

describe("placeToast on a phone held sideways", () => {
	const screen = { width: 851, height: 393 };
	const own = box(10, 249, 831, 46);
	const header = box(0, 0, 851, 48);

	test("goes between the header and the keyboard where that is high enough", () => {
		expect(place({ own, screen, header, keyboard: box(225, 111, 402, 282) })).toEqual({ left: 10, width: 831, top: 56 });
	});

	test("goes beside the keyboard before it covers the header", () => {
		const low = { width: 851, height: 340 };
		const at = place({ own: box(10, 196, 831, 46), screen: low, header, keyboard: box(449, 58, 402, 282) });
		expect(at).toMatchObject({ left: 8, width: 433 });
		expect(at?.top).toBeGreaterThanOrEqual(56);
	});

	test("goes under the keyboard where no side has the width", () => {
		expect(place({ own, screen, header, keyboard: box(100, 0, 651, 300) })?.top).toBe(308);
	});

	test("covers the header only when nothing else is left", () => {
		expect(place({ own, screen, header, keyboard: box(100, 70, 651, 323) })?.top).toBe(8);
	});
});
