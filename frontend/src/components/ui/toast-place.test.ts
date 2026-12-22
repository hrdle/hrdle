import { describe, expect, test } from "bun:test";
import { placeToast } from "./toast-place";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

describe("placeToast", () => {
	const tablet = { width: 1080, height: 810 };
	const toast = box(300, 666, 480, 48);

	test("stays without a keyboard, and beside one it does not reach", () => {
		expect(placeToast(toast, null, tablet)).toBeNull();
		expect(placeToast(toast, box(0, 500, 300, 310), tablet)).toBeNull();
		expect(placeToast(toast, box(300, 50, 400, 300), tablet)).toBeNull();
	});

	test("goes as far above the keyboard as it stood from the bottom edge", () => {
		expect(placeToast(toast, box(678, 528, 402, 282), tablet)).toEqual({ top: 528 - 96 - 48 });
	});

	test("goes under a keyboard at the top that reaches it", () => {
		expect(placeToast(box(10, 60, 390, 48), box(200, 50, 400, 282), { width: 851, height: 420 })).toEqual({ top: 340 });
	});

	const sideways = { width: 851, height: 393 };
	const wide = box(10, 233, 831, 48);

	test("with no height above or below, goes to the roomier side", () => {
		expect(placeToast(wide, box(449, 60, 402, 333), sideways)).toEqual({ left: 8, width: 433 });
		expect(placeToast(wide, box(0, 60, 402, 333), sideways)).toEqual({ left: 410, width: 433 });
	});

	test("with none beside either, stands on the keyboard's edge", () => {
		expect(placeToast(wide, box(225, 60, 402, 333), sideways)).toEqual({ top: 8 });
	});
});
